import express from 'express';
import cors from 'cors';
import multer from 'multer';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'csv-parse/sync';
import { z } from 'zod';
import { Queue } from 'bullmq';
import dotenv from 'dotenv';
import { pool, audit, event } from './db.js';
dotenv.config();
const app = express();
app.use(cors({ origin: process.env.WEB_ORIGIN || 'http://localhost:3000' }));
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true }));
app.use('/api', (_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
function requireSameOrigin(req: express.Request, res: express.Response): boolean {
  const expectedOrigin = (process.env.WEB_ORIGIN || 'http://localhost:3000').replace(/\/+$/, '');
  if (req.get('origin') === expectedOrigin) return true;
  res.status(403).json({ error: 'Request origin is not allowed.' });
  return false;
}
app.use('/api', (req, res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method) || req.path === '/unsubscribe') return next();
  if (requireSameOrigin(req, res)) next();
});
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });
const resumeUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, callback) => {
    if (path.extname(file.originalname).toLowerCase() !== '.pdf' || file.mimetype !== 'application/pdf') {
      callback(new Error('Choose a PDF file.'));
      return;
    }
    callback(null, true);
  }
});
const redisUrl = new URL(process.env.REDIS_URL || 'redis://localhost:6379');
const connection = { host: redisUrl.hostname, port: Number(redisUrl.port || 6379), ...(redisUrl.password ? { password: redisUrl.password } : {}) };
const queue = new Queue('coldreach-email', { connection });
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../');
const configuredResumeDirectory = process.env.RESUME_STORAGE_DIR;
const resumeStorageDir = configuredResumeDirectory
  ? path.resolve(path.isAbsolute(configuredResumeDirectory) ? configuredResumeDirectory : path.join(projectRoot, configuredResumeDirectory))
  : path.resolve(projectRoot, '..', 'coldreach-private-resumes');
const resumePathFromProject = path.relative(projectRoot, resumeStorageDir);
if (resumePathFromProject === '' || (resumePathFromProject !== '..' && !resumePathFromProject.startsWith(`..${path.sep}`) && !path.isAbsolute(resumePathFromProject))) {
  throw new Error('RESUME_STORAGE_DIR must be outside the project directory.');
}

function resumeFilePath(storageKey: string): string {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(storageKey)) {
    throw new Error('Invalid stored resume key.');
  }
  return path.join(resumeStorageDir, `${storageKey}.pdf`);
}

function publicJob<T extends Record<string, unknown>>(job: T) {
  const { resume_storage_key: _resumeStorageKey, followup_queue_job_id: _queueJobId, ...safeJob } = job;
  return safeJob;
}

function safeResumeName(name: string): string {
  return path.basename(name).replace(/[^\w .()-]/g, '_').slice(0, 180) || 'resume.pdf';
}

async function removeScheduledQueueJob(jobId: string | null): Promise<void> {
  if (!jobId) return;
  const queued = await queue.getJob(jobId);
  if (!queued) return;
  const state = await queued.getState();
  if (state !== 'delayed' && state !== 'waiting') return;
  try {
    await queued.remove();
  } catch (error) {
    if (error instanceof Error && /locked/i.test(error.message)) {
      console.warn('A follow-up job became active while being cancelled; the worker will recheck application status.');
      return;
    }
    throw error;
  }
}

app.get('/api/health', async (_req, res) => {
  try { await pool.query('SELECT 1'); res.json({ ok: true, database: true }); }
  catch { res.status(503).json({ ok: false, database: false }); }
});

app.get('/api/dashboard', async (_req, res) => {
  const q = await pool.query(`
    SELECT
      (SELECT COUNT(*)::int FROM contacts) contacts,
      (SELECT COUNT(*)::int FROM campaigns) campaigns,
      (SELECT COUNT(*)::int FROM email_events WHERE event_type='email_accepted') sent,
      (SELECT COUNT(*)::int FROM email_events WHERE event_type='email_failed') failed,
      (SELECT COUNT(*)::int FROM replies) replies,
      (SELECT COUNT(*)::int FROM contacts WHERE status='unsubscribed') unsubscribed
  `);
  const recent = await pool.query('SELECT id,name,status,created_at FROM campaigns ORDER BY created_at DESC LIMIT 5');
  res.json({ stats: q.rows[0], recent: recent.rows });
});

app.get('/api/contacts', async (req, res) => {
  const search = String(req.query.search || '').trim();
  const result = await pool.query(
    `SELECT c.*, EXISTS(SELECT 1 FROM suppression_list s WHERE lower(s.email)=lower(c.email)) AS suppressed
     FROM contacts c WHERE ($1='' OR c.email ILIKE $2 OR c.first_name ILIKE $2 OR c.company ILIKE $2)
     ORDER BY c.created_at DESC LIMIT 500`,
    [search, `%${search}%`]
  );
  res.json({ contacts: result.rows });
});

app.post('/api/contacts/paste', async (req, res) => {
  const parsed = z.object({ emails: z.string().trim().min(1) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Paste at least one email address.' });

  const addresses = parsed.data.emails.split(/[\s,;]+/).filter(Boolean);
  let imported = 0;
  let duplicates = 0;
  const invalidEmails: string[] = [];

  for (const address of addresses) {
    const email = address.toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      invalidEmails.push(address);
      continue;
    }

    const result = await pool.query(
      `INSERT INTO contacts(email,first_name,last_name,company,job_title,source)
       VALUES($1,'','','','','Pasted email') ON CONFLICT(email) DO NOTHING RETURNING id`,
      [email]
    );
    if (result.rowCount) imported++;
    else duplicates++;
  }

  await audit('contacts_imported', 'contact', undefined, {
    source: 'paste',
    imported,
    duplicates,
    invalid: invalidEmails.length
  });
  res.json({
    imported,
    duplicates,
    invalid: invalidEmails.length,
    invalidEmails: invalidEmails.slice(0, 10)
  });
});

app.post('/api/contacts/import', upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Upload a CSV file.' });
  let rows: any[];
  try { rows = parse(req.file.buffer.toString('utf8'), { columns: true, skip_empty_lines: true, trim: true, bom: true }); }
  catch { return res.status(400).json({ error: 'Could not parse CSV. Check the header row.' }); }
  let imported = 0, duplicates = 0, invalid = 0;
  for (const row of rows) {
    const email = String(row.email || row.Email || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { invalid++; continue; }
    try {
      const r = await pool.query(
        `INSERT INTO contacts(email,first_name,last_name,company,job_title,source)
         VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(email) DO NOTHING RETURNING id`,
        [email, row.firstName || row.first_name || row.FirstName || '', row.lastName || row.last_name || row.LastName || '',
         row.company || row.Company || '', row.jobTitle || row.job_title || row.JobTitle || '', row.source || 'CSV import']
      );
      if (r.rowCount) imported++; else duplicates++;
    } catch { invalid++; }
  }
  await audit('contacts_imported', 'contact', undefined, { imported, duplicates, invalid });
  res.json({ imported, duplicates, invalid, totalRows: rows.length });
});

const jobApplicationSchema = z.object({
  company: z.string().trim().min(1).max(200),
  jobTitle: z.string().trim().min(1).max(200),
  recruiterName: z.string().trim().max(120).optional().default(''),
  recipientEmail: z.string().trim().email().transform(email => email.toLowerCase()),
  jobUrl: z.union([z.string().trim().url(), z.literal('')]).optional().default(''),
  applicationDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  emailType: z.enum(['application', 'recruiter_introduction']),
  subjectTemplate: z.string().trim().min(1).max(250),
  bodyTemplate: z.string().trim().min(1).max(20000)
});
const jobApplicationUpdateSchema = jobApplicationSchema.partial().extend({
  status: z.enum(['draft', 'ready', 'replied', 'interview', 'rejected']).optional()
});

app.get('/api/jobs', async (_req, res) => {
  const result = await pool.query(
    `SELECT ja.*, c.status AS contact_status,
            EXISTS(SELECT 1 FROM suppression_list s WHERE lower(s.email)=lower(ja.recipient_email)) AS suppressed
     FROM job_applications ja JOIN contacts c ON c.id=ja.contact_id
     ORDER BY ja.application_date DESC, ja.created_at DESC LIMIT 500`
  );
  res.json({ jobs: result.rows.map(publicJob) });
});

app.post('/api/jobs', async (req, res) => {
  const parsed = jobApplicationSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid job application.' });
  const d = parsed.data;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const suppressed = await client.query('SELECT 1 FROM suppression_list WHERE lower(email)=lower($1)', [d.recipientEmail]);
    if (suppressed.rowCount) throw new Error('This recipient is on the suppression list and cannot be emailed.');
    const nameParts = d.recruiterName.split(/\s+/).filter(Boolean);
    let contact = await client.query(
      `INSERT INTO contacts(email,first_name,last_name,company,job_title,source)
       VALUES($1,$2,$3,$4,$5,'Job application portal') ON CONFLICT(email) DO NOTHING RETURNING id,status`,
      [d.recipientEmail,nameParts[0] || '',nameParts.slice(1).join(' '),d.company,d.jobTitle]
    );
    if (!contact.rowCount) {
      contact = await client.query('SELECT id,status FROM contacts WHERE lower(email)=lower($1)', [d.recipientEmail]);
    }
    if (!contact.rowCount || contact.rows[0].status !== 'active') throw new Error('This contact is inactive and cannot be emailed.');
    const created = await client.query(
      `INSERT INTO job_applications(contact_id,company,job_title,recruiter_name,recipient_email,job_url,application_date,email_type,subject_template,body_template)
       VALUES($1,$2,$3,$4,$5,$6,$7::date,$8,$9,$10) RETURNING *`,
      [contact.rows[0].id,d.company,d.jobTitle,d.recruiterName,d.recipientEmail,d.jobUrl,d.applicationDate || new Date().toISOString().slice(0,10),d.emailType,d.subjectTemplate,d.bodyTemplate]
    );
    await client.query('COMMIT');
    await audit('job_application_created', 'job_application', created.rows[0].id, { emailType: d.emailType });
    res.status(201).json({ job: publicJob(created.rows[0]) });
  } catch (e: any) {
    await client.query('ROLLBACK');
    res.status(400).json({ error: e.message || 'Could not create job application.' });
  } finally { client.release(); }
});

app.patch('/api/jobs/:id', async (req, res) => {
  const parsed = jobApplicationUpdateSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid job application update.' });
  const d = parsed.data;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const current = await client.query('SELECT * FROM job_applications WHERE id=$1 FOR UPDATE', [req.params.id]);
    if (!current.rowCount) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Job application not found.' });
    }
    const existing = current.rows[0];
    const contentChanged = Object.keys(d).some(key => key !== 'status');
    if (contentChanged && !['draft','ready'].includes(existing.status)) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Only draft or ready job applications can be edited.' });
    }
    if (d.status === 'ready' && !['draft','ready'].includes(existing.status)) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Only a draft can be approved for sending.' });
    }
    if (['replied','interview','rejected'].includes(d.status || '') && !['sent','replied','interview'].includes(existing.status)) {
      await client.query('ROLLBACK');
      return res.status(409).json({ error: 'Update the application outcome after it has been sent.' });
    }
    let contactId = existing.contact_id;
    const recipientEmail = d.recipientEmail || existing.recipient_email;
    if (recipientEmail !== existing.recipient_email) {
      const suppressed = await client.query('SELECT 1 FROM suppression_list WHERE lower(email)=lower($1)', [recipientEmail]);
      if (suppressed.rowCount) throw new Error('This recipient is on the suppression list and cannot be emailed.');
      const recruiterName = d.recruiterName ?? existing.recruiter_name;
      const nameParts = recruiterName.split(/\s+/).filter(Boolean);
      let contact = await client.query(
        `INSERT INTO contacts(email,first_name,last_name,company,job_title,source)
         VALUES($1,$2,$3,$4,$5,'Job application portal') ON CONFLICT(email) DO NOTHING RETURNING id,status`,
        [recipientEmail,nameParts[0] || '',nameParts.slice(1).join(' '),d.company ?? existing.company,d.jobTitle ?? existing.job_title]
      );
      if (!contact.rowCount) contact = await client.query('SELECT id,status FROM contacts WHERE lower(email)=lower($1)', [recipientEmail]);
      if (!contact.rowCount || contact.rows[0].status !== 'active') throw new Error('This contact is inactive and cannot be emailed.');
      contactId = contact.rows[0].id;
    }
    const nextStatus = contentChanged && existing.status === 'ready' ? 'draft' : d.status ?? existing.status;
    const cancelFollowup = ['replied', 'interview', 'rejected'].includes(nextStatus) && existing.followup_status === 'scheduled';
    const updated = await client.query(
      `UPDATE job_applications SET
         contact_id=$2, company=$3, job_title=$4, recruiter_name=$5, recipient_email=$6, job_url=$7,
         application_date=$8::date, email_type=$9, subject_template=$10, body_template=$11, status=$12,
         followup_status=CASE WHEN $13 THEN 'cancelled' ELSE followup_status END,
         followup_queue_job_id=CASE WHEN $13 THEN NULL ELSE followup_queue_job_id END,
         updated_at=NOW()
       WHERE id=$1 RETURNING *`,
      [req.params.id,contactId,d.company ?? existing.company,d.jobTitle ?? existing.job_title,d.recruiterName ?? existing.recruiter_name,
       recipientEmail,d.jobUrl ?? existing.job_url,d.applicationDate ?? existing.application_date,d.emailType ?? existing.email_type,
       d.subjectTemplate ?? existing.subject_template,d.bodyTemplate ?? existing.body_template,nextStatus,cancelFollowup]
    );
    await client.query('COMMIT');
    if (cancelFollowup) {
      try {
        await removeScheduledQueueJob(existing.followup_queue_job_id);
      } catch {
        console.error('Could not remove the cancelled follow-up from the queue; the worker will recheck application status.');
      }
    }
    await audit('job_application_updated', 'job_application', req.params.id, { status: updated.rows[0].status });
    res.json({ job: publicJob(updated.rows[0]) });
  } catch (e: any) {
    await client.query('ROLLBACK');
    res.status(400).json({ error: e.message || 'Could not update job application.' });
  } finally { client.release(); }
});

app.post('/api/jobs/:id/resume', resumeUpload.single('resume'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Choose a PDF resume to attach.' });
  if (!req.file.buffer.subarray(0, 1024).includes(Buffer.from('%PDF-'))) {
    return res.status(400).json({ error: 'The selected file is not a valid PDF.' });
  }
  const existing = await pool.query('SELECT status,resume_storage_key FROM job_applications WHERE id=$1', [req.params.id]);
  if (!existing.rowCount) return res.status(404).json({ error: 'Job application not found.' });
  if (!['draft', 'ready'].includes(existing.rows[0].status)) {
    return res.status(409).json({ error: 'A resume can only be changed before the application email is sent.' });
  }

  const storageKey = randomUUID();
  const newPath = resumeFilePath(storageKey);
  let saved = false;
  try {
    await mkdir(resumeStorageDir, { recursive: true, mode: 0o700 });
    await writeFile(newPath, req.file.buffer, { flag: 'wx', mode: 0o600 });
    const updated = await pool.query(
      `UPDATE job_applications SET resume_storage_key=$2,resume_original_name=$3,
       status=CASE WHEN status='ready' THEN 'draft' ELSE status END,updated_at=NOW()
       WHERE id=$1 AND status IN ('draft','ready') RETURNING *`,
      [req.params.id, storageKey, safeResumeName(req.file.originalname)]
    );
    if (!updated.rowCount) {
      await unlink(newPath);
      return res.status(409).json({ error: 'The application changed while the resume was uploading. Try again.' });
    }
    saved = true;
    const previousKey = existing.rows[0].resume_storage_key as string | null;
    if (previousKey) {
      try {
        await unlink(resumeFilePath(previousKey));
      } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
          console.error('Could not remove a replaced resume file.');
        }
      }
    }
    res.status(201).json({ job: publicJob(updated.rows[0]) });
  } catch (error) {
    if (!saved) {
      try {
        await unlink(newPath);
      } catch (cleanupError) {
        if (!(cleanupError instanceof Error && 'code' in cleanupError && cleanupError.code === 'ENOENT')) {
          console.error('Could not clean up an incomplete resume upload.');
        }
      }
    }
    console.error('Resume upload failed.');
    res.status(500).json({ error: 'Could not save the resume. Check private storage permissions and try again.' });
  }
});

app.get('/api/jobs/:id/resume', async (req, res) => {
  const result = await pool.query('SELECT resume_storage_key FROM job_applications WHERE id=$1', [req.params.id]);
  if (!result.rowCount || !result.rows[0].resume_storage_key) {
    return res.status(404).json({ error: 'No resume is attached to this application.' });
  }
  try {
    const file = await readFile(resumeFilePath(result.rows[0].resume_storage_key));
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'attachment; filename="resume.pdf"');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.send(file);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return res.status(404).json({ error: 'The attached resume file is missing from private storage.' });
    }
    console.error('Could not read a stored resume file.');
    return res.status(500).json({ error: 'Could not read the attached resume.' });
  }
});

app.delete('/api/jobs/:id/resume', async (req, res) => {
  const updated = await pool.query(
    `WITH resume_to_remove AS (
       SELECT id,resume_storage_key FROM job_applications WHERE id=$1 AND status IN ('draft','ready') FOR UPDATE
     )
     UPDATE job_applications ja SET resume_storage_key=NULL,resume_original_name=NULL,
       status=CASE WHEN ja.status='ready' THEN 'draft' ELSE ja.status END,updated_at=NOW()
     FROM resume_to_remove WHERE ja.id=resume_to_remove.id RETURNING resume_to_remove.resume_storage_key`,
    [req.params.id]
  );
  if (!updated.rowCount) {
    const exists = await pool.query('SELECT 1 FROM job_applications WHERE id=$1', [req.params.id]);
    return res.status(exists.rowCount ? 409 : 404).json({
      error: exists.rowCount ? 'A resume can only be removed before the application email is sent.' : 'Job application not found.'
    });
  }
  const storageKey = updated.rows[0].resume_storage_key as string | null;
  if (storageKey) {
    try {
      await unlink(resumeFilePath(storageKey));
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
        console.error('Could not remove a detached resume file.');
        return res.status(500).json({ error: 'The resume was detached, but private storage cleanup failed.' });
      }
    }
  }
  res.json({ ok: true });
});

const jobFollowupSchema = z.object({
  dueAt: z.string().datetime({ offset: true }),
  subjectTemplate: z.string().trim().min(1).max(250),
  bodyTemplate: z.string().trim().min(1).max(20000)
});

app.post('/api/jobs/:id/follow-up', async (req, res) => {
  const parsed = jobFollowupSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Provide a future date, subject, and follow-up message.' });
  const dueAt = new Date(parsed.data.dueAt);
  if (dueAt.getTime() < Date.now() + 60_000 || dueAt.getTime() > Date.now() + 365 * 24 * 60 * 60 * 1000) {
    return res.status(400).json({ error: 'Schedule the follow-up at least one minute from now and within one year.' });
  }

  const client = await pool.connect();
  let transactionOpen = false;
  try {
    await client.query('BEGIN');
    transactionOpen = true;
    const current = await client.query('SELECT status,followup_status FROM job_applications WHERE id=$1 FOR UPDATE', [req.params.id]);
    if (!current.rowCount) {
      await client.query('ROLLBACK');
      transactionOpen = false;
      return res.status(404).json({ error: 'Job application not found.' });
    }
    if (current.rows[0].status !== 'sent' || !['none', 'cancelled', 'failed'].includes(current.rows[0].followup_status)) {
      await client.query('ROLLBACK');
      transactionOpen = false;
      return res.status(409).json({ error: 'A follow-up can be scheduled once for a sent application with no active follow-up.' });
    }
    const queueJobId = `job-followup-${req.params.id}-${Date.now()}`;
    const updated = await client.query(
      `UPDATE job_applications SET followup_due_at=$2,followup_subject_template=$3,followup_body_template=$4,
       followup_status='scheduled',followup_queue_job_id=$5,updated_at=NOW() WHERE id=$1 RETURNING *`,
      [req.params.id,dueAt,parsed.data.subjectTemplate,parsed.data.bodyTemplate,queueJobId]
    );
    await queue.add('send-job-follow-up', { jobApplicationId: req.params.id }, {
      jobId: queueJobId,
      delay: dueAt.getTime() - Date.now(),
      attempts: 3,
      backoff: { type: 'exponential', delay: 5000 },
      removeOnComplete: 1000,
      removeOnFail: 1000
    });
    await client.query(
      'INSERT INTO audit_logs(action,entity_type,entity_id,detail) VALUES($1,$2,$3,$4)',
      ['job_followup_scheduled','job_application',req.params.id,JSON.stringify({ dueAt: dueAt.toISOString() })]
    );
    await client.query('COMMIT');
    transactionOpen = false;
    res.status(201).json({ job: publicJob(updated.rows[0]) });
  } catch (error) {
    if (transactionOpen) await client.query('ROLLBACK');
    console.error('Could not schedule a job follow-up.', error instanceof Error ? error.message : String(error));
    res.status(500).json({ error: 'Could not schedule the follow-up. Try again.' });
  } finally {
    client.release();
  }
});

app.delete('/api/jobs/:id/follow-up', async (req, res) => {
  const client = await pool.connect();
  let queueJobId: string | null = null;
  let transactionOpen = false;
  try {
    await client.query('BEGIN');
    transactionOpen = true;
    const current = await client.query('SELECT followup_status,followup_queue_job_id FROM job_applications WHERE id=$1 FOR UPDATE', [req.params.id]);
    if (!current.rowCount) {
      await client.query('ROLLBACK');
      transactionOpen = false;
      return res.status(404).json({ error: 'Job application not found.' });
    }
    if (current.rows[0].followup_status !== 'scheduled') {
      await client.query('ROLLBACK');
      transactionOpen = false;
      return res.status(409).json({ error: 'There is no scheduled follow-up to cancel.' });
    }
    queueJobId = current.rows[0].followup_queue_job_id;
    await client.query(
      `UPDATE job_applications SET followup_status='cancelled',followup_queue_job_id=NULL,updated_at=NOW()
       WHERE id=$1`,
      [req.params.id]
    );
    await client.query(
      'INSERT INTO audit_logs(action,entity_type,entity_id,detail) VALUES($1,$2,$3,$4)',
      ['job_followup_cancelled','job_application',req.params.id,'{}']
    );
    await client.query('COMMIT');
    transactionOpen = false;
    try {
      await removeScheduledQueueJob(queueJobId);
    } catch (error) {
      console.error('Could not remove a cancelled follow-up from the queue.', error instanceof Error ? error.message : String(error));
    }
    res.json({ ok: true });
  } catch (error) {
    if (transactionOpen) await client.query('ROLLBACK');
    console.error('Could not cancel a job follow-up.', error instanceof Error ? error.message : String(error));
    res.status(500).json({ error: 'Could not cancel the follow-up. Try again.' });
  } finally {
    client.release();
  }
});

app.post('/api/jobs/:id/send', async (req, res) => {
  const current = await pool.query(
    `SELECT ja.status, c.status AS contact_status,
            EXISTS(SELECT 1 FROM suppression_list s WHERE lower(s.email)=lower(ja.recipient_email)) AS suppressed
     FROM job_applications ja JOIN contacts c ON c.id=ja.contact_id WHERE ja.id=$1`,
    [req.params.id]
  );
  if (!current.rowCount) return res.status(404).json({ error: 'Job application not found.' });
  if (current.rows[0].status !== 'ready') return res.status(409).json({ error: 'Preview and approve this job email before sending.' });
  if (current.rows[0].contact_status !== 'active' || current.rows[0].suppressed) {
    await pool.query("UPDATE job_applications SET status='ready',last_error='Contact is inactive or suppressed',updated_at=NOW() WHERE id=$1", [req.params.id]);
    return res.status(409).json({ error: 'This contact is inactive or suppressed and cannot be emailed.' });
  }
  const claimed = await pool.query(
    "UPDATE job_applications SET status='sending',last_error=NULL,updated_at=NOW() WHERE id=$1 AND status='ready' RETURNING id",
    [req.params.id]
  );
  if (!claimed.rowCount) return res.status(409).json({ error: 'This application is already being sent or has changed.' });
  try {
    await queue.add('send-job-application', { jobApplicationId: req.params.id }, {
      jobId: `job-application-${req.params.id}-${Date.now()}`,
      attempts: 3, backoff: { type: 'exponential', delay: 5000 }, removeOnComplete: 1000, removeOnFail: 1000
    });
  } catch (e: any) {
    await pool.query("UPDATE job_applications SET status='ready',last_error=$2,updated_at=NOW() WHERE id=$1 AND status='sending'", [req.params.id,String(e.message || e).slice(0,1000)]);
    throw e;
  }
  await audit('job_application_queued', 'job_application', req.params.id);
  res.json({ ok: true, queued: true });
});

const campaignSchema = z.object({
  name: z.string().trim().min(1).max(120),
  subject: z.string().trim().min(1).max(250),
  body: z.string().min(1).max(20000),
  // Select existing contacts, paste addresses manually, or use both.
  contactIds: z.array(z.string().uuid()).max(Number(process.env.MAX_CAMPAIGN_RECIPIENTS || 200)).default([]),
  manualEmails: z.string().max(50000).optional().default(''),
  scheduledAt: z.string().datetime().optional().nullable(),
  sendDelayMs: z.number().int().min(1000).max(3600000).default(Number(process.env.DEFAULT_SEND_DELAY_MS || 5000)),
  followupEnabled: z.boolean().default(false),
  followupDelayHours: z.number().int().min(24).max(720).default(72),
  followupSubject: z.string().max(250).optional().default(''),
  followupBody: z.string().max(20000).optional().default('')
});
app.get('/api/campaigns', async (_req, res) => {
  const result = await pool.query(`
    SELECT c.*, COUNT(cr.id)::int AS recipients,
      COUNT(cr.id) FILTER (WHERE cr.status='sent')::int AS sent_count,
      COUNT(cr.id) FILTER (WHERE cr.status='failed')::int AS failed_count,
      COUNT(cr.id) FILTER (WHERE cr.status='replied')::int AS replied_count
    FROM campaigns c LEFT JOIN campaign_recipients cr ON cr.campaign_id=c.id
    GROUP BY c.id ORDER BY c.created_at DESC`);
  res.json({ campaigns: result.rows });
});
app.post('/api/campaigns', async (req, res) => {
  const parsed = campaignSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid campaign.' });
  const d = parsed.data;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const emailCandidates = [...new Set(String(d.manualEmails || '').split(/[\s,;]+/).map(v => v.trim().toLowerCase()).filter(Boolean))];
    const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    const invalidManual = emailCandidates.filter(email => !emailPattern.test(email));
    const manualEmails = emailCandidates.filter(email => emailPattern.test(email));
    const maxRecipients = Number(process.env.MAX_CAMPAIGN_RECIPIENTS || 200);
    if (new Set([...d.contactIds, ...manualEmails]).size > maxRecipients) throw new Error(`A campaign can include at most ${maxRecipients} unique recipients.`);
    if (!d.contactIds.length && !manualEmails.length) throw new Error('Select existing contacts or paste at least one valid email address.');
    // Manual entries become normal contacts so suppression, history, and analytics still apply.
    for (const email of manualEmails) {
      await client.query(
        `INSERT INTO contacts(email,first_name,last_name,company,job_title,source) VALUES($1,'','','','','Manual campaign entry') ON CONFLICT(email) DO NOTHING`,
        [email]);
    }
    const contacts = await client.query(
      `SELECT c.id,c.status,c.email,EXISTS(SELECT 1 FROM suppression_list s WHERE lower(s.email)=lower(c.email)) suppressed
       FROM contacts c WHERE c.id=ANY($1::uuid[]) OR lower(c.email)=ANY($2::text[])`, [d.contactIds, manualEmails]);
    const foundIds = new Set(contacts.rows.map((c:any) => c.id));
    if (d.contactIds.some((id:string) => !foundIds.has(id))) throw new Error('One or more selected contacts were not found. Refresh the page and try again.');
    const eligible = contacts.rows.filter((c:any) => c.status === 'active' && !c.suppressed);
    if (!eligible.length) throw new Error('No eligible recipients: all selected addresses are suppressed or inactive.');
    const created = await client.query(
      `INSERT INTO campaigns(name,subject,body,scheduled_at,send_delay_ms,followup_enabled,followup_delay_hours,followup_subject,followup_body)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [d.name,d.subject,d.body,d.scheduledAt || null,d.sendDelayMs,d.followupEnabled,d.followupDelayHours,d.followupSubject,d.followupBody]);
    for (const c of eligible) await client.query(
      'INSERT INTO campaign_recipients(campaign_id,contact_id) VALUES($1,$2) ON CONFLICT DO NOTHING',
      [created.rows[0].id,c.id]);
    await client.query('COMMIT');
    await audit('campaign_created', 'campaign', created.rows[0].id, { eligibleRecipients: eligible.length });
    res.status(201).json({ campaign: created.rows[0], eligibleRecipients: eligible.length, invalidManualEmails: invalidManual.length, invalidManualExamples: invalidManual.slice(0, 5) });
  } catch (e: any) {
    await client.query('ROLLBACK');
    res.status(400).json({ error: e.message || 'Could not create campaign.' });
  } finally { client.release(); }
});

app.get('/api/campaigns/:id/recipients', async (req, res) => {
  const r = await pool.query(`SELECT cr.*,c.email,c.first_name,c.last_name,c.company FROM campaign_recipients cr JOIN contacts c ON c.id=cr.contact_id WHERE cr.campaign_id=$1 ORDER BY cr.created_at`, [req.params.id]);
  res.json({ recipients: r.rows });
});

app.post('/api/campaigns/:id/launch', async (req, res) => {
  const campaign = await pool.query('SELECT * FROM campaigns WHERE id=$1', [req.params.id]);
  if (!campaign.rowCount) return res.status(404).json({ error: 'Campaign not found.' });
  const c = campaign.rows[0];
  if (['running','completed','cancelled'].includes(c.status)) return res.status(400).json({ error: `Campaign is ${c.status}.` });
  const recipients = await pool.query(
    `SELECT cr.id,cr.contact_id,ct.email FROM campaign_recipients cr JOIN contacts ct ON ct.id=cr.contact_id
     WHERE cr.campaign_id=$1 AND cr.status='queued' AND ct.status='active'
       AND NOT EXISTS(SELECT 1 FROM suppression_list s WHERE lower(s.email)=lower(ct.email))`,
    [c.id]);
  if (!recipients.rowCount) return res.status(400).json({ error: 'No eligible queued recipients.' });
  const scheduleTime = c.scheduled_at ? new Date(c.scheduled_at).getTime() : Date.now();
  if (scheduleTime < Date.now() - 60000) { /* launch now when schedule is in the past */ }
  await pool.query("UPDATE campaigns SET status=$1, approved_at=NOW(), updated_at=NOW() WHERE id=$2", [c.scheduled_at && scheduleTime > Date.now() ? 'scheduled' : 'running', c.id]);
  let delay = Math.max(0, scheduleTime - Date.now());
  for (const r of recipients.rows) {
    await queue.add('send-email', { campaignId: c.id, recipientId: r.id, followup: false }, {
      delay, removeOnComplete: 1000, removeOnFail: 1000,
      attempts: 3, backoff: { type: 'exponential', delay: 5000 },
      jobId: `initial-${r.id}`
    });
    delay += Math.max(1000, Number(c.send_delay_ms));
  }
  await audit('campaign_approved_and_queued', 'campaign', c.id, { recipients: recipients.rowCount });
  res.json({ ok: true, queued: recipients.rowCount, scheduledAt: c.scheduled_at });
});

app.post('/api/campaigns/:id/pause', async (req, res) => {
  const r = await pool.query("UPDATE campaigns SET status='paused',updated_at=NOW() WHERE id=$1 AND status IN ('running','scheduled') RETURNING id", [req.params.id]);
  if (!r.rowCount) return res.status(400).json({ error: 'Campaign cannot be paused in its current state.' });
  await audit('campaign_paused', 'campaign', req.params.id);
  res.json({ ok: true });
});
app.post('/api/campaigns/:id/resume', async (req, res) => {
  const r = await pool.query("UPDATE campaigns SET status='running',updated_at=NOW() WHERE id=$1 AND status='paused' RETURNING id", [req.params.id]);
  if (!r.rowCount) return res.status(400).json({ error: 'Campaign is not paused.' });
  const jobs = await pool.query(`SELECT cr.id FROM campaign_recipients cr JOIN contacts ct ON ct.id=cr.contact_id WHERE cr.campaign_id=$1 AND cr.status='queued' AND ct.status='active' AND NOT EXISTS(SELECT 1 FROM suppression_list s WHERE lower(s.email)=lower(ct.email))`, [req.params.id]);
  const c = await pool.query('SELECT send_delay_ms FROM campaigns WHERE id=$1', [req.params.id]);
  let delay = 0;
  for (const row of jobs.rows) {
    await queue.add('send-email', { campaignId: req.params.id, recipientId: row.id, followup: false }, { delay, jobId: `resume-${row.id}-${Date.now()}`, attempts: 3, backoff: { type:'exponential', delay:5000 }, removeOnComplete:1000, removeOnFail:1000 });
    delay += Math.max(1000, Number(c.rows[0]?.send_delay_ms || 5000));
  }
  await audit('campaign_resumed', 'campaign', req.params.id, { queued: jobs.rowCount });
  res.json({ ok: true, queued: jobs.rowCount });
});

app.get('/api/replies', async (_req, res) => {
  const r = await pool.query(`SELECT rp.*,ct.email,ct.first_name,ct.last_name,ca.name AS campaign_name FROM replies rp JOIN contacts ct ON ct.id=rp.contact_id LEFT JOIN campaigns ca ON ca.id=rp.campaign_id ORDER BY rp.received_at DESC LIMIT 500`);
  res.json({ replies: r.rows });
});
app.post('/api/replies', async (req, res) => {
  const schema = z.object({ email: z.string().email(), campaignId: z.string().uuid().optional(), subject: z.string().max(250).optional(), snippet: z.string().max(2000).optional() });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Provide a valid email and optional campaign ID.' });
  const d = parsed.data;
  const contact = await pool.query('SELECT id FROM contacts WHERE lower(email)=lower($1)', [d.email]);
  if (!contact.rowCount) return res.status(404).json({ error: 'Contact not found.' });
  const client = await pool.connect();
  let transactionOpen = false;
  try {
    await client.query('BEGIN');
    transactionOpen = true;
    const r = await client.query(
      'INSERT INTO replies(contact_id,campaign_id,subject,snippet,source) VALUES($1,$2,$3,$4,$5) RETURNING *',
      [contact.rows[0].id,d.campaignId || null,d.subject || '',d.snippet || '', 'manual']
    );
    await client.query(
      "UPDATE campaign_recipients SET status='replied',replied_at=NOW() WHERE contact_id=$1 AND ($2::uuid IS NULL OR campaign_id=$2)",
      [contact.rows[0].id,d.campaignId || null]
    );
    const cancelled = await client.query(
      `WITH affected AS (
         SELECT id,status,followup_status,followup_queue_job_id FROM job_applications
         WHERE contact_id=$1 AND (status='sent' OR followup_status='scheduled') FOR UPDATE
       )
       UPDATE job_applications ja SET
         status=CASE WHEN affected.status='sent' THEN 'replied' ELSE ja.status END,
         followup_status=CASE WHEN affected.followup_status='scheduled' THEN 'cancelled' ELSE ja.followup_status END,
         followup_queue_job_id=CASE WHEN affected.followup_status='scheduled' THEN NULL ELSE ja.followup_queue_job_id END,
         updated_at=NOW()
       FROM affected WHERE ja.id=affected.id RETURNING affected.followup_queue_job_id`,
      [contact.rows[0].id]
    );
    await client.query(
      'INSERT INTO email_events(event_type,campaign_id,contact_id,detail) VALUES($1,$2,$3,$4)',
      ['reply_received',d.campaignId || null,contact.rows[0].id,JSON.stringify({ source: 'manual' })]
    );
    await client.query(
      'INSERT INTO audit_logs(action,entity_type,entity_id,detail) VALUES($1,$2,$3,$4)',
      ['reply_recorded','reply',r.rows[0].id,JSON.stringify({ email: d.email })]
    );
    await client.query('COMMIT');
    transactionOpen = false;
    for (const row of cancelled.rows) {
      try {
        await removeScheduledQueueJob(row.followup_queue_job_id);
      } catch (error) {
        console.error('Could not remove a cancelled follow-up from the queue.', error instanceof Error ? error.message : String(error));
      }
    }
    res.status(201).json({ reply: r.rows[0] });
  } catch (error: any) {
    if (transactionOpen) await client.query('ROLLBACK');
    res.status(500).json({ error: error.message || 'Could not record reply.' });
  } finally {
    client.release();
  }
});

app.get('/api/analytics', async (_req, res) => {
  const totals = await pool.query(`SELECT event_type,COUNT(*)::int count FROM email_events GROUP BY event_type ORDER BY event_type`);
  const perCampaign = await pool.query(`SELECT c.id,c.name,c.status,COUNT(cr.id)::int recipients,COUNT(cr.id) FILTER(WHERE cr.status='sent')::int sent,COUNT(cr.id) FILTER(WHERE cr.status='failed')::int failed,COUNT(cr.id) FILTER(WHERE cr.status='replied')::int replied FROM campaigns c LEFT JOIN campaign_recipients cr ON cr.campaign_id=c.id GROUP BY c.id ORDER BY c.created_at DESC`);
  res.json({ events: totals.rows, campaigns: perCampaign.rows });
});

app.get('/api/suppression', async (_req, res) => {
  const r = await pool.query('SELECT * FROM suppression_list ORDER BY created_at DESC LIMIT 1000');
  res.json({ suppressed: r.rows });
});
app.post('/api/unsubscribe', async (req, res) => {
  const parsed = z.object({ email: z.string().email() }).safeParse(req.body);
  if (!parsed.success) return res.status(400).send('Invalid email address.');
  const email = parsed.data.email.trim().toLowerCase();
  await pool.query('INSERT INTO suppression_list(email,reason) VALUES($1,$2) ON CONFLICT(email) DO NOTHING', [email,'unsubscribe']);
  await pool.query("UPDATE contacts SET status='unsubscribed',updated_at=NOW() WHERE lower(email)=lower($1)", [email]);
  await pool.query("UPDATE campaign_recipients cr SET status='suppressed' FROM contacts c WHERE cr.contact_id=c.id AND lower(c.email)=lower($1) AND cr.status='queued'", [email]);
  await audit('contact_unsubscribed', 'contact', email);
  res.status(200).send('You have been unsubscribed. No further campaign emails will be sent.');
});

app.get('/api/activity', async (_req, res) => {
  const r = await pool.query('SELECT * FROM email_events ORDER BY created_at DESC LIMIT 100');
  res.json({ events: r.rows });
});

app.use((error: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
  if (error instanceof multer.MulterError) {
    const status = error.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
    return res.status(status).json({ error: status === 413 ? 'PDF resumes must be 10 MB or smaller.' : 'Invalid resume upload.' });
  }
  if (error instanceof Error && error.message === 'Choose a PDF file.') {
    return res.status(400).json({ error: error.message });
  }
  next(error);
});

const port = Number(process.env.PORT || 4000);
const host = process.env.API_HOST || '127.0.0.1';
app.listen(port, host, () => console.log(`ColdReach API listening on http://${host}:${port}`));
