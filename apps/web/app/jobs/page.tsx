'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';

const API = '';
const templates = {
  application: {
    subjectTemplate: 'Application for {{jobTitle}} at {{company}}',
    bodyTemplate: 'Dear {{firstName}},\n\nI am writing to apply for the {{jobTitle}} position at {{company}}. My background is relevant to the role, and I would welcome the opportunity to discuss how I can contribute.\n\nThank you for your consideration.\n\nBest regards,\nKushagra Rai'
  },
  recruiter_introduction: {
    subjectTemplate: 'Interest in the {{jobTitle}} role at {{company}}',
    bodyTemplate: 'Hi {{firstName}},\n\nI came across the {{jobTitle}} opportunity at {{company}} and wanted to introduce myself. I would appreciate the chance to learn more about the role and share how my experience may be relevant.\n\nWould you be open to a brief conversation?\n\nBest regards,\nKushagra Rai'
  }
};

type EmailType = keyof typeof templates;
type JobStatus = 'draft' | 'ready' | 'sending' | 'sent' | 'replied' | 'interview' | 'rejected';
type Job = {
  id: string;
  company: string;
  job_title: string;
  recruiter_name: string;
  recipient_email: string;
  job_url: string;
  application_date: string;
  email_type: EmailType;
  subject_template: string;
  body_template: string;
  status: JobStatus;
  sent_at: string | null;
  last_error: string | null;
  resume_original_name: string | null;
  followup_due_at: string | null;
  followup_sent_at: string | null;
  followup_status: 'none' | 'scheduled' | 'sending' | 'sent' | 'cancelled' | 'failed';
};
type JobForm = {
  company: string;
  jobTitle: string;
  recruiterName: string;
  recipientEmail: string;
  jobUrl: string;
  applicationDate: string;
  emailType: EmailType;
  subjectTemplate: string;
  bodyTemplate: string;
};
type FollowupForm = {
  dueAt: string;
  subjectTemplate: string;
  bodyTemplate: string;
};

function localDate() {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function blankForm(): JobForm {
  return {
    company: '',
    jobTitle: '',
    recruiterName: '',
    recipientEmail: '',
    jobUrl: '',
    applicationDate: localDate(),
    emailType: 'application',
    ...templates.application
  };
}

function localDateTime(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}T${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

function blankFollowup(): FollowupForm {
  const dueAt = new Date(Date.now() + 72 * 60 * 60 * 1000);
  return {
    dueAt: localDateTime(dueAt),
    subjectTemplate: 'Following up on {{jobTitle}} at {{company}}',
    bodyTemplate: 'Hello {{firstName}},\n\nI wanted to follow up on my application for {{jobTitle}} at {{company}}. I remain interested and would be glad to provide any additional information.\n\nBest regards,\nKushagra Rai'
  };
}

function personalize(text: string, values: Pick<JobForm, 'company' | 'jobTitle' | 'recruiterName' | 'recipientEmail' | 'jobUrl'>) {
  const names = values.recruiterName.trim().split(/\s+/).filter(Boolean);
  const fields: Record<string, string> = {
    firstName: names[0] || 'there',
    lastName: names.slice(1).join(' '),
    company: values.company,
    jobTitle: values.jobTitle,
    email: values.recipientEmail,
    jobUrl: values.jobUrl
  };
  return text.replace(/{{\s*([a-zA-Z0-9_]+)\s*}}/g, (_match, key: string) => fields[key] ?? '');
}

export default function Jobs() {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [form, setForm] = useState<JobForm>(blankForm);
  const [editingId, setEditingId] = useState('');
  const [reviewing, setReviewing] = useState<Job | null>(null);
  const [resumeFile, setResumeFile] = useState<File | null>(null);
  const [followupJob, setFollowupJob] = useState<Job | null>(null);
  const [followupForm, setFollowupForm] = useState<FollowupForm | null>(null);
  const [followupBusy, setFollowupBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const resumeInput = useRef<HTMLInputElement>(null);

  async function load() {
    try {
      const response = await fetch(`${API}/api/jobs`);
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not load job applications.');
      setJobs(data.jobs || []);
    } catch (error: any) {
      setMessage(error.message || 'API unavailable.');
    }
  }

  useEffect(() => { load(); }, []);

  function update<K extends keyof JobForm>(key: K, value: JobForm[K]) {
    setForm(current => ({ ...current, [key]: value }));
  }

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (resumeFile && (!resumeFile.name.toLowerCase().endsWith('.pdf') || resumeFile.size > 10 * 1024 * 1024)) {
      setMessage('Choose a PDF file no larger than 10 MB.');
      return;
    }
    setBusy(true);
    setMessage('');
    const selectedResume = resumeFile;
    try {
      const response = await fetch(`${API}/api/jobs${editingId ? `/${editingId}` : ''}`, {
        method: editingId ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form)
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not save job application.');
      const savedId = data.job.id;
      setForm(blankForm());
      setEditingId('');
      setResumeFile(null);
      if (resumeInput.current) resumeInput.current.value = '';
      if (selectedResume) {
        const upload = new FormData();
        upload.append('resume', selectedResume);
        const resumeResponse = await fetch(`${API}/api/jobs/${savedId}/resume`, { method: 'POST', body: upload });
        const resumeData = await resumeResponse.json();
        if (!resumeResponse.ok) {
          setMessage(`Application saved as a draft, but the resume was not attached: ${resumeData.error || 'Upload failed.'}`);
          await load();
          return;
        }
      }
      setMessage(editingId ? 'Draft updated. Preview and approve it before sending.' : 'Job application saved as a draft.');
      await load();
    } catch (error: any) {
      setMessage(error.message || 'Could not save job application.');
    } finally {
      setBusy(false);
    }
  }

  function edit(job: Job) {
    setEditingId(job.id);
    setResumeFile(null);
    if (resumeInput.current) resumeInput.current.value = '';
    setForm({
      company: job.company,
      jobTitle: job.job_title,
      recruiterName: job.recruiter_name,
      recipientEmail: job.recipient_email,
      jobUrl: job.job_url,
      applicationDate: String(job.application_date).slice(0, 10),
      emailType: job.email_type,
      subjectTemplate: job.subject_template,
      bodyTemplate: job.body_template
    });
    setMessage('');
  }

  async function uploadResume(job: Job, file: File) {
    if (!file.name.toLowerCase().endsWith('.pdf') || file.size > 10 * 1024 * 1024) {
      setMessage('Choose a PDF file no larger than 10 MB.');
      return;
    }
    const upload = new FormData();
    upload.append('resume', file);
    setBusy(true);
    setMessage('');
    try {
      const response = await fetch(`${API}/api/jobs/${job.id}/resume`, { method: 'POST', body: upload });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not attach the resume.');
      setMessage('Resume stored privately. Review and approve the application email again before sending.');
      await load();
    } catch (error: any) {
      setMessage(error.message || 'Could not attach the resume.');
    } finally {
      setBusy(false);
    }
  }

  async function removeResume(job: Job) {
    if (!window.confirm(`Remove the resume attached to ${job.company}?`)) return;
    try {
      const response = await fetch(`${API}/api/jobs/${job.id}/resume`, { method: 'DELETE' });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not remove the resume.');
      setMessage('Resume removed from this application.');
      await load();
    } catch (error: any) {
      setMessage(error.message || 'Could not remove the resume.');
    }
  }

  function openFollowup(job: Job) {
    setFollowupJob(job);
    setFollowupForm(blankFollowup());
  }

  async function scheduleFollowup() {
    if (!followupJob || !followupForm) return;
    const dueAt = new Date(followupForm.dueAt);
    if (Number.isNaN(dueAt.getTime())) {
      setMessage('Choose a valid follow-up date and time.');
      return;
    }
    if (!window.confirm(`Schedule one real follow-up email to ${followupJob.recipient_email} for ${dueAt.toLocaleString()}?`)) return;
    setFollowupBusy(true);
    setMessage('');
    try {
      const response = await fetch(`${API}/api/jobs/${followupJob.id}/follow-up`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...followupForm, dueAt: dueAt.toISOString() })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not schedule the follow-up.');
      setFollowupJob(null);
      setFollowupForm(null);
      setMessage('One follow-up email is scheduled. It will be cancelled if you record a reply.');
      await load();
    } catch (error: any) {
      setMessage(error.message || 'Could not schedule the follow-up.');
    } finally {
      setFollowupBusy(false);
    }
  }

  async function cancelFollowup(job: Job) {
    if (!window.confirm(`Cancel the scheduled follow-up for ${job.company}?`)) return;
    try {
      const response = await fetch(`${API}/api/jobs/${job.id}/follow-up`, { method: 'DELETE' });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not cancel the follow-up.');
      setMessage('Scheduled follow-up cancelled.');
      await load();
    } catch (error: any) {
      setMessage(error.message || 'Could not cancel the follow-up.');
    }
  }

  async function approve(job: Job) {
    try {
      const response = await fetch(`${API}/api/jobs/${job.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'ready' })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not approve this email.');
      setMessage('Email approved. It will send only after you click Send application.');
      setReviewing(null);
      await load();
    } catch (error: any) {
      setMessage(error.message || 'Could not approve this email.');
    }
  }

  async function send(job: Job) {
    const attachmentNotice = job.resume_original_name ? ` with the attached resume "${job.resume_original_name}"` : '';
    const confirmed = window.confirm(`Send this real email to ${job.recipient_email} about ${job.job_title} at ${job.company}${attachmentNotice}?`);
    if (!confirmed) return;
    try {
      setBusy(true);
      const response = await fetch(`${API}/api/jobs/${job.id}/send`, { method: 'POST' });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not queue this email.');
      setMessage('Application email queued for sending.');
      await load();
    } catch (error: any) {
      setMessage(error.message || 'Could not queue this email.');
    } finally {
      setBusy(false);
    }
  }

  async function updateStatus(job: Job, status: 'replied' | 'interview' | 'rejected') {
    try {
      const response = await fetch(`${API}/api/jobs/${job.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not update application status.');
      setMessage(`Application marked ${status}.`);
      await load();
    } catch (error: any) {
      setMessage(error.message || 'Could not update application status.');
    }
  }

  const previewValues = (job: Job): JobForm => ({
    company: job.company,
    jobTitle: job.job_title,
    recruiterName: job.recruiter_name,
    recipientEmail: job.recipient_email,
    jobUrl: job.job_url,
    applicationDate: String(job.application_date).slice(0, 10),
    emailType: job.email_type,
    subjectTemplate: job.subject_template,
    bodyTemplate: job.body_template
  });

  return (
    <Layout title="Jobs" active="/jobs">
      <div className="page-head">
        <div>
          <h2 style={{ fontSize: 16, margin: 0 }}>Job application tracker</h2>
          <p>Keep applications organized and send each reviewed email individually.</p>
        </div>
        <Link className="btn" href="/">← Dashboard</Link>
      </div>
      {message && <div className={`notice ${/could not|error|inactive|suppression/i.test(message) ? 'error' : ''}`}>{message}</div>}

      <div className="card">
        <div className="card-head">
          <h2>{editingId ? 'Edit draft' : 'Add a job application'}</h2>
          <span className="badge good">Drafts never send automatically</span>
        </div>
        <form onSubmit={save}>
          <div className="form-grid">
            <div className="field">
              <label>Company</label>
              <input className="input" required maxLength={200} value={form.company} onChange={event => update('company', event.target.value)} />
            </div>
            <div className="field">
              <label>Role</label>
              <input className="input" required maxLength={200} value={form.jobTitle} onChange={event => update('jobTitle', event.target.value)} />
            </div>
            <div className="field">
              <label>Recruiter/contact name</label>
              <input className="input" maxLength={120} value={form.recruiterName} onChange={event => update('recruiterName', event.target.value)} placeholder="Used by {{firstName}}" />
            </div>
            <div className="field">
              <label>Recipient email</label>
              <input className="input" required type="email" value={form.recipientEmail} onChange={event => update('recipientEmail', event.target.value)} />
            </div>
            <div className="field">
              <label>Job link</label>
              <input className="input" type="url" value={form.jobUrl} onChange={event => update('jobUrl', event.target.value)} placeholder="https://..." />
            </div>
            <div className="field">
              <label>Resume PDF (optional, max 10 MB)</label>
              <input
                ref={resumeInput}
                className="input"
                type="file"
                accept="application/pdf,.pdf"
                onChange={event => setResumeFile(event.target.files?.[0] || null)}
              />
              {resumeFile && <span className="small muted">Selected: {resumeFile.name}</span>}
            </div>
            <div className="field">
              <label>Application date</label>
              <input className="input" required type="date" value={form.applicationDate} onChange={event => update('applicationDate', event.target.value)} />
            </div>
            <div className="field full">
              <label>Email template</label>
              <select className="input" value={form.emailType} onChange={event => {
                const emailType = event.target.value as EmailType;
                setForm(current => ({ ...current, emailType, ...templates[emailType] }));
              }}>
                <option value="application">Job application</option>
                <option value="recruiter_introduction">Recruiter introduction</option>
              </select>
            </div>
            <div className="field full">
              <label>Subject template</label>
              <input className="input" required maxLength={250} value={form.subjectTemplate} onChange={event => update('subjectTemplate', event.target.value)} />
            </div>
            <div className="field full">
              <label>Email body template</label>
              <textarea required maxLength={20000} value={form.bodyTemplate} onChange={event => update('bodyTemplate', event.target.value)} />
              <span className="small muted">Personalization fields: {'{{firstName}}'}, {'{{lastName}}'}, {'{{company}}'}, {'{{jobTitle}}'}, {'{{email}}'}, {'{{jobUrl}}'}.</span>
            </div>
          </div>
          <div className="notice info">
            <b>Preview</b>
            <p><b>To:</b> {form.recipientEmail || 'Recipient email'}</p>
            <p><b>Subject:</b> {personalize(form.subjectTemplate, form)}</p>
            <pre style={{ whiteSpace: 'pre-wrap', fontFamily: 'inherit' }}>{personalize(form.bodyTemplate, form)}</pre>
          </div>
          <div className="toolbar">
            <button className="btn primary" disabled={busy}>{busy ? 'Saving…' : editingId ? 'Update draft' : 'Save as draft'}</button>
            {editingId && <button type="button" className="btn" onClick={() => { setEditingId(''); setForm(blankForm()); }}>Cancel edit</button>}
          </div>
        </form>
      </div>

      {followupJob && followupForm && (
        <div className="card" style={{ marginTop: 16 }}>
          <div className="card-head">
            <h2>Review follow-up</h2>
            <button className="btn" onClick={() => { setFollowupJob(null); setFollowupForm(null); }}>Close</button>
          </div>
          <div className="form-grid">
            <div className="field full">
              <label>Send at</label>
              <input
                className="input"
                type="datetime-local"
                min={localDateTime(new Date(Date.now() + 60_000))}
                value={followupForm.dueAt}
                onChange={event => setFollowupForm({ ...followupForm, dueAt: event.target.value })}
              />
            </div>
            <div className="field full">
              <label>Subject template</label>
              <input
                className="input"
                maxLength={250}
                value={followupForm.subjectTemplate}
                onChange={event => setFollowupForm({ ...followupForm, subjectTemplate: event.target.value })}
              />
            </div>
            <div className="field full">
              <label>Follow-up message</label>
              <textarea
                maxLength={20000}
                value={followupForm.bodyTemplate}
                onChange={event => setFollowupForm({ ...followupForm, bodyTemplate: event.target.value })}
              />
            </div>
          </div>
          <div className="notice info">
            <b>To:</b> {followupJob.recipient_email}
            <p><b>Subject:</b> {personalize(followupForm.subjectTemplate, previewValues(followupJob))}</p>
            <pre style={{ whiteSpace: 'pre-wrap', fontFamily: 'inherit' }}>{personalize(followupForm.bodyTemplate, previewValues(followupJob))}</pre>
            This sends one email only after you confirm. Recording a reply cancels it; inbox replies are not detected automatically.
          </div>
          <button className="btn primary" disabled={followupBusy} onClick={scheduleFollowup}>
            {followupBusy ? 'Scheduling…' : 'Approve & schedule follow-up'}
          </button>
        </div>
      )}

      {reviewing && (
        <div className="card" style={{ marginTop: 16 }}>
          <div className="card-head">
            <h2>Review before approval</h2>
            <button className="btn" onClick={() => setReviewing(null)}>Close preview</button>
          </div>
          <p><b>To:</b> {reviewing.recipient_email}</p>
          <p><b>Subject:</b> {personalize(reviewing.subject_template, previewValues(reviewing))}</p>
          {reviewing.resume_original_name && <p><b>Resume attachment:</b> {reviewing.resume_original_name}</p>}
          <pre style={{ whiteSpace: 'pre-wrap', fontFamily: 'inherit' }}>{personalize(reviewing.body_template, previewValues(reviewing))}</pre>
          <button className="btn primary" onClick={() => approve(reviewing)}>Approve this email</button>
        </div>
      )}

      <div className="card" style={{ marginTop: 16 }}>
        <div className="card-head"><h2>Applications</h2><span className="badge">{jobs.length}</span></div>
        <div className="table-wrap">
          <table>
            <thead><tr><th>COMPANY / ROLE</th><th>CONTACT</th><th>DATE</th><th>STATUS</th><th>ACTIONS</th></tr></thead>
            <tbody>
              {jobs.map(job => (
                <tr key={job.id}>
                  <td>
                    <b>{job.company}</b>
                    <div className="muted small">{job.job_title}</div>
                    {job.job_url && <a className="small" href={job.job_url} target="_blank" rel="noreferrer">Job listing ↗</a>}
                    {job.resume_original_name && <div className="small muted">Resume: {job.resume_original_name}</div>}
                    {job.followup_status !== 'none' && (
                      <div className="small muted">
                        Follow-up: {job.followup_status}{job.followup_due_at ? ` · ${new Date(job.followup_due_at).toLocaleString()}` : ''}
                      </div>
                    )}
                  </td>
                  <td>{job.recruiter_name || 'Recruiter'}<div className="muted small">{job.recipient_email}</div></td>
                  <td>{String(job.application_date).slice(0, 10)}</td>
                  <td><span className={`badge ${['ready','sent','replied','interview'].includes(job.status) ? 'good' : 'warn'}`}>{job.status}</span>{job.last_error && <div className="small muted">{job.last_error}</div>}</td>
                  <td>
                    <div className="toolbar" style={{ margin: 0 }}>
                      {job.resume_original_name && <a className="btn" href={`${API}/api/jobs/${job.id}/resume`}>Resume PDF</a>}
                      {['draft','ready'].includes(job.status) && (
                        <label className="btn">
                          {job.resume_original_name ? 'Replace PDF' : 'Attach PDF'}
                          <input
                            type="file"
                            accept="application/pdf,.pdf"
                            hidden
                            disabled={busy}
                            onChange={event => {
                              const file = event.target.files?.[0];
                              event.target.value = '';
                              if (file) void uploadResume(job, file);
                            }}
                          />
                        </label>
                      )}
                      {job.resume_original_name && ['draft','ready'].includes(job.status) && <button className="btn" onClick={() => removeResume(job)}>Remove PDF</button>}
                      {['draft','ready'].includes(job.status) && <button className="btn" onClick={() => edit(job)}>Edit</button>}
                      {job.status === 'draft' && <button className="btn primary" onClick={() => setReviewing(job)}>Preview & approve</button>}
                      {job.status === 'ready' && <button className="btn primary" disabled={busy} onClick={() => send(job)}>Send application</button>}
                      {job.status === 'sent' && !['scheduled','sending','sent'].includes(job.followup_status) && <button className="btn" onClick={() => openFollowup(job)}>Schedule follow-up</button>}
                      {job.followup_status === 'scheduled' && <button className="btn danger" onClick={() => cancelFollowup(job)}>Cancel follow-up</button>}
                      {['sent','replied','interview'].includes(job.status) && <select className="input" value={job.status} onChange={event => updateStatus(job, event.target.value as 'replied' | 'interview' | 'rejected')}>
                        {job.status === 'sent' && <option value="sent">Sent</option>}
                        {job.status !== 'interview' && <option value="replied">Replied</option>}
                        <option value="interview">Interview</option>
                        <option value="rejected">Rejected</option>
                      </select>}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!jobs.length && <div className="empty">No job applications yet. Add one above to get started.</div>}
        </div>
      </div>
    </Layout>
  );
}

function Layout({ children, title, active }: { children: React.ReactNode; title: string; active: string }) {
  return <div className="shell"><aside className="sidebar"><Link className="brand" href="/"><span className="logo">↗</span>ColdReach<span style={{ color: 'var(--accent)' }}>.</span></Link><div className="eyebrow">WORKSPACE</div><nav className="nav">{[['⌂','Overview','/'],['♙','Contacts','/contacts'],['▣','Jobs','/jobs'],['▤','Campaigns','/campaigns'],['◷','Automation','/automation'],['↩','Replies','/replies'],['▥','Analytics','/analytics']].map(([icon,label,url])=><Link key={url} className={url===active?'active':''} href={url}><span className="nav-icon">{icon}</span>{label}</Link>)}</nav><div className="side-bottom"><span className="status-dot"/><b className="small">Workspace ready</b><p>Review every email before sending.</p></div></aside><main className="main"><header className="topbar"><div><div className="crumb">Workspace / {title}</div><h1 className="page-title">{title}</h1></div><div className="avatar">KR</div></header>{children}</main></div>;
}
