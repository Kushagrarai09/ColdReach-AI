import { Worker, type Job } from 'bullmq';
import nodemailer from 'nodemailer';
import pg from 'pg';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import dotenv from 'dotenv';
import { fileURLToPath } from 'node:url';
dotenv.config({ path: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../.env') });
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../');
const configuredResumeDirectory = process.env.RESUME_STORAGE_DIR;
const resumeStorageDir = configuredResumeDirectory
  ? path.resolve(path.isAbsolute(configuredResumeDirectory) ? configuredResumeDirectory : path.join(projectRoot, configuredResumeDirectory))
  : path.resolve(projectRoot, '..', 'coldreach-private-resumes');
const resumePathFromProject = path.relative(projectRoot, resumeStorageDir);
if (resumePathFromProject === '' || (resumePathFromProject !== '..' && !resumePathFromProject.startsWith(`..${path.sep}`) && !path.isAbsolute(resumePathFromProject))) {
  throw new Error('RESUME_STORAGE_DIR must be outside the project directory.');
}
const redisUrl = new URL(process.env.REDIS_URL || 'redis://localhost:6379');
const connection = { host: redisUrl.hostname, port: Number(redisUrl.port || 6379), ...(redisUrl.password ? { password: redisUrl.password } : {}) };
const transporter = nodemailer.createTransport({
  host: 'smtp.gmail.com', port: 465, secure: true,
  auth: { user: process.env.GMAIL_USER, pass: process.env.GMAIL_APP_PASSWORD }
});
function render(s: string, c: any) {
  return s.replace(/{{\s*([a-zA-Z0-9_]+)\s*}}/g, (_m, key) => {
    const map: Record<string,string> = {
      firstName: c.first_name || '', lastName: c.last_name || '', company: c.company || '',
      jobTitle: c.job_title || '', email: c.email || '', jobUrl: c.job_url || ''
    };
    return map[key] ?? '';
  });
}
async function event(type: string, campaignId: string | null, contactId: string | null, recipientId: string | null, detail: unknown = {}) {
  await pool.query('INSERT INTO email_events(event_type,campaign_id,contact_id,recipient_id,detail) VALUES($1,$2,$3,$4,$5)', [type,campaignId,contactId,recipientId,JSON.stringify(detail)]);
}
async function completeCampaignIfDrained(campaignId: string) {
  const remaining = await pool.query("SELECT COUNT(*)::int n FROM campaign_recipients WHERE campaign_id=$1 AND status='queued'", [campaignId]);
  if (remaining.rows[0].n === 0) {
    await pool.query("UPDATE campaigns SET status='completed',updated_at=NOW() WHERE id=$1 AND status IN ('running','scheduled')", [campaignId]);
  }
}
async function sendJobApplication(job: Job) {
  const { jobApplicationId } = job.data as { jobApplicationId: string };
  const q = await pool.query(`
    SELECT ja.*,c.status contact_status,
           EXISTS(SELECT 1 FROM suppression_list s WHERE lower(s.email)=lower(ja.recipient_email)) suppressed
    FROM job_applications ja JOIN contacts c ON c.id=ja.contact_id WHERE ja.id=$1`, [jobApplicationId]);
  if (!q.rowCount) return;
  const r = q.rows[0];
  if (r.status !== 'sending') return;
  if (r.contact_status !== 'active' || r.suppressed) {
    await pool.query("UPDATE job_applications SET status='ready',last_error='Contact is inactive or suppressed',updated_at=NOW() WHERE id=$1 AND status='sending'", [jobApplicationId]);
    await event('email_suppressed', null, r.contact_id, null, { jobApplicationId, reason: 'contact inactive or suppressed' });
    return;
  }
  const nameParts = String(r.recruiter_name || '').trim().split(/\s+/).filter(Boolean);
  const context = {
    first_name: nameParts[0] || 'there',
    last_name: nameParts.slice(1).join(' '),
    company: r.company,
    job_title: r.job_title,
    email: r.recipient_email,
    job_url: r.job_url
  };
  const subject = render(r.subject_template, context);
  const body = render(r.body_template, context);
  if (!subject.trim() || !body.trim()) throw new Error('Rendered job email subject/body is empty.');
  const unsubscribeUrl = `${process.env.PUBLIC_BASE_URL || 'http://localhost:4000'}/api/unsubscribe`;
  let sent: nodemailer.SentMessageInfo;
  try {
    if (!process.env.GMAIL_USER || !process.env.GMAIL_APP_PASSWORD) throw new Error('Gmail SMTP credentials are missing.');
    const attachments: NonNullable<nodemailer.SendMailOptions['attachments']> = [];
    if (r.resume_storage_key) {
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(r.resume_storage_key)) {
        throw new Error('Stored resume reference is invalid.');
      }
      const filename = String(r.resume_original_name || 'resume.pdf').replace(/[^\w .()-]/g, '_').slice(0, 180) || 'resume.pdf';
      attachments.push({
        filename,
        content: await readFile(path.join(resumeStorageDir, `${r.resume_storage_key}.pdf`)),
        contentType: 'application/pdf'
      });
    }
    sent = await transporter.sendMail({
      from: `"${process.env.FROM_NAME || 'Kushagra Rai'}" <${process.env.GMAIL_USER}>`,
      to: r.recipient_email,
      subject,
      text: body,
      attachments,
      headers: { 'List-Unsubscribe': `<${unsubscribeUrl}?email=${encodeURIComponent(r.recipient_email)}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' }
    });
  } catch (e: any) {
    const attempt = job.attemptsMade + 1;
    const attempts = Number(job.opts.attempts || 1);
    const terminalFailure = attempt >= attempts;
    const lastError = String(e instanceof Error ? e.message : e).slice(0, 1000);
    await event(terminalFailure ? 'email_failed' : 'email_retrying', null, r.contact_id, null, {
      jobApplicationId, message: lastError, attempt, attempts
    });
    if (terminalFailure) {
      await pool.query("UPDATE job_applications SET status='ready',last_error=$2,updated_at=NOW() WHERE id=$1 AND status='sending'", [jobApplicationId,lastError]);
    } else {
      await pool.query("UPDATE job_applications SET last_error=$2 WHERE id=$1 AND status='sending'", [jobApplicationId,lastError]);
    }
    throw e;
  }
  const messageId = sent.messageId || null;
  await pool.query(
    "UPDATE job_applications SET status='sent',sent_at=NOW(),provider_message_id=$2,last_error=NULL,updated_at=NOW() WHERE id=$1 AND status='sending'",
    [jobApplicationId,messageId]
  );
  await event('email_accepted', null, r.contact_id, null, { jobApplicationId, messageId });
}

async function sendJobFollowup(job: Job) {
  const { jobApplicationId } = job.data as { jobApplicationId: string };
  const client = await pool.connect();
  let transactionOpen = false;
  try {
    await client.query('BEGIN');
    transactionOpen = true;
    const q = await client.query(`
      SELECT ja.*,c.status contact_status,
             EXISTS(SELECT 1 FROM suppression_list s WHERE lower(s.email)=lower(ja.recipient_email)) suppressed
      FROM job_applications ja JOIN contacts c ON c.id=ja.contact_id
      WHERE ja.id=$1 FOR UPDATE OF ja`, [jobApplicationId]);
    if (!q.rowCount) {
      await client.query('ROLLBACK');
      transactionOpen = false;
      return;
    }
    const r = q.rows[0];
    if (r.status !== 'sent' || r.followup_status !== 'scheduled') {
      await client.query('ROLLBACK');
      transactionOpen = false;
      return;
    }
    if (r.contact_status !== 'active' || r.suppressed) {
      await client.query(
        "UPDATE job_applications SET followup_status='cancelled',followup_queue_job_id=NULL,updated_at=NOW() WHERE id=$1",
        [jobApplicationId]
      );
      await client.query(
        "INSERT INTO email_events(event_type,contact_id,detail) VALUES('email_suppressed',$1,$2)",
        [r.contact_id, JSON.stringify({ jobApplicationId, reason: 'contact inactive or suppressed' })]
      );
      await client.query('COMMIT');
      transactionOpen = false;
      return;
    }

    const nameParts = String(r.recruiter_name || '').trim().split(/\s+/).filter(Boolean);
    const context = {
      first_name: nameParts[0] || 'there',
      last_name: nameParts.slice(1).join(' '),
      company: r.company,
      job_title: r.job_title,
      email: r.recipient_email,
      job_url: r.job_url
    };
    const subject = render(r.followup_subject_template || '', context);
    const body = render(r.followup_body_template || '', context);
    if (!subject.trim() || !body.trim()) throw new Error('Rendered job follow-up subject/body is empty.');
    await client.query("UPDATE job_applications SET followup_status='sending' WHERE id=$1", [jobApplicationId]);

    let sent: nodemailer.SentMessageInfo;
    try {
      if (!process.env.GMAIL_USER || !process.env.GMAIL_APP_PASSWORD) throw new Error('Gmail SMTP credentials are missing.');
      const unsubscribeUrl = `${process.env.PUBLIC_BASE_URL || 'http://localhost:4000'}/api/unsubscribe`;
      sent = await transporter.sendMail({
        from: `"${process.env.FROM_NAME || 'Kushagra Rai'}" <${process.env.GMAIL_USER}>`,
        to: r.recipient_email,
        subject,
        text: body,
        headers: {
          'List-Unsubscribe': `<${unsubscribeUrl}?email=${encodeURIComponent(r.recipient_email)}>`,
          'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click'
        }
      });
    } catch (error) {
      await client.query('ROLLBACK');
      transactionOpen = false;
      const attempt = job.attemptsMade + 1;
      const attempts = Number(job.opts.attempts || 1);
      const terminalFailure = attempt >= attempts;
      const lastError = String(error instanceof Error ? error.message : error).slice(0, 1000);
      await pool.query(
        `UPDATE job_applications SET followup_status=$2,
         followup_queue_job_id=CASE WHEN $2='failed' THEN NULL ELSE followup_queue_job_id END,
         last_error=$3,updated_at=NOW() WHERE id=$1 AND followup_status='scheduled'`,
        [jobApplicationId, terminalFailure ? 'failed' : 'scheduled', lastError]
      );
      await event(terminalFailure ? 'email_failed' : 'email_retrying', null, r.contact_id, null, {
        jobApplicationId, message: lastError, attempt, attempts
      });
      throw error;
    }

    await client.query(
      `UPDATE job_applications SET followup_status='sent',followup_sent_at=NOW(),followup_queue_job_id=NULL,
       last_error=NULL,updated_at=NOW() WHERE id=$1`,
      [jobApplicationId]
    );
    await client.query(
      "INSERT INTO email_events(event_type,contact_id,detail) VALUES('job_followup_sent',$1,$2)",
      [r.contact_id, JSON.stringify({ jobApplicationId, messageId: sent.messageId || null })]
    );
    await client.query('COMMIT');
    transactionOpen = false;
  } catch (error) {
    if (transactionOpen) await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

const worker = new Worker('coldreach-email', async job => {
  if (job.name === 'send-job-application') return sendJobApplication(job);
  if (job.name === 'send-job-follow-up') return sendJobFollowup(job);
  const { campaignId, recipientId, followup } = job.data as { campaignId:string; recipientId:string; followup:boolean };
  const q = await pool.query(`
    SELECT cr.*, ca.subject,ca.body,ca.status campaign_status,ca.followup_enabled,ca.followup_delay_hours,ca.followup_subject,ca.followup_body,
           ct.email,ct.first_name,ct.last_name,ct.company,ct.job_title,ct.status contact_status,
           EXISTS(SELECT 1 FROM suppression_list s WHERE lower(s.email)=lower(ct.email)) suppressed
    FROM campaign_recipients cr JOIN campaigns ca ON ca.id=cr.campaign_id JOIN contacts ct ON ct.id=cr.contact_id
    WHERE cr.id=$1 AND cr.campaign_id=$2`, [recipientId,campaignId]);
  if (!q.rowCount) return;
  const r = q.rows[0];
  if (r.campaign_status === 'paused' || r.campaign_status === 'cancelled' || (r.campaign_status === 'completed' && !followup)) return;
  if (r.contact_status !== 'active' || r.suppressed || r.status === 'replied' || r.status === 'suppressed') {
    await pool.query("UPDATE campaign_recipients SET status='suppressed' WHERE id=$1 AND status='queued'", [recipientId]);
    await event('email_suppressed', campaignId, r.contact_id, recipientId, { reason: 'contact inactive, suppressed, or replied' });
    return;
  }
  if (followup) {
    if (!r.followup_enabled || r.status !== 'sent') return;
  } else if (r.status !== 'queued') return;

  const subject = render(followup ? r.followup_subject : r.subject, r);
  let body = render(followup ? r.followup_body : r.body, r);
  if (!subject || !body.trim()) throw new Error('Rendered subject/body is empty.');
  const unsubscribeUrl = `${process.env.PUBLIC_BASE_URL || 'http://localhost:4000'}/api/unsubscribe`;
  body += `\n\n---\nTo stop future outreach, reply to this email with "unsubscribe" or contact the sender.`;
  let messageId: string | null = null;
  try {
    if (!process.env.GMAIL_USER || !process.env.GMAIL_APP_PASSWORD) throw new Error('Gmail SMTP credentials are missing.');
    const sent = await transporter.sendMail({
      from: `"${process.env.FROM_NAME || 'Kushagra Rai'}" <${process.env.GMAIL_USER}>`,
      to: r.email, subject, text: body,
      headers: { 'List-Unsubscribe': `<${unsubscribeUrl}?email=${encodeURIComponent(r.email)}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' }
    });
    messageId = sent.messageId || null;
    await event('email_accepted', campaignId, r.contact_id, recipientId, { messageId });
  } catch (e:any) {
    const attempt = job.attemptsMade + 1;
    const attempts = Number(job.opts.attempts || 1);
    const terminalFailure = attempt >= attempts;
    await event(terminalFailure ? 'email_failed' : 'email_retrying', campaignId, r.contact_id, recipientId, {
      message: e instanceof Error ? e.message : String(e), attempt, attempts
    });
    const lastError = String(e instanceof Error ? e.message : e).slice(0, 1000);
    if (!followup && terminalFailure) {
      await pool.query("UPDATE campaign_recipients SET status='failed',last_error=$2 WHERE id=$1", [recipientId,lastError]);
      await completeCampaignIfDrained(campaignId);
    } else {
      await pool.query("UPDATE campaign_recipients SET last_error=$2 WHERE id=$1", [recipientId,lastError]);
    }
    throw e;
  }
  if (followup) {
    await pool.query("UPDATE campaign_recipients SET followup_sent_at=NOW(),last_error=NULL WHERE id=$1", [recipientId]);
    await event('followup_sent', campaignId, r.contact_id, recipientId);
  } else {
    await pool.query("UPDATE campaign_recipients SET status='sent',sent_at=NOW(),provider_message_id=$2,last_error=NULL WHERE id=$1", [recipientId,messageId]);
    if (r.followup_enabled) {
      // Follow-up rechecks reply/suppression/campaign state immediately before sending.
      const { Queue } = await import('bullmq');
      const queue = new Queue('coldreach-email', { connection });
      await queue.add('send-email', { campaignId, recipientId, followup: true }, {
        delay: Math.max(24, Number(r.followup_delay_hours)) * 60 * 60 * 1000,
        jobId: `followup-${recipientId}`, attempts: 2, backoff: { type:'exponential', delay:5000 }, removeOnComplete:1000, removeOnFail:1000
      });
      await queue.close();
    }
  }
  await completeCampaignIfDrained(campaignId);
}, { connection, concurrency: 2 });
worker.on('completed', job => console.log(`Job ${job.id} completed`));
worker.on('failed', (job, err) => console.error(`Job ${job?.id} failed:`, err.message));
console.log('ColdReach worker running. Campaign sends are controlled from the application.');
process.on('SIGINT', async () => { await worker.close(); await pool.end(); process.exit(0); });
