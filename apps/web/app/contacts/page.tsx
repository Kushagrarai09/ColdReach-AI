'use client';

import { useEffect, useState, type FormEvent } from 'react';
import Link from 'next/link';

type Contact = {
  id: string;
  email: string;
  first_name: string;
  last_name: string;
  company: string;
  job_title: string;
  source: string;
  status: string;
  suppressed: boolean;
};

type ImportResult = {
  imported: number;
  duplicates: number;
  invalid: number;
  invalidEmails?: string[];
  error?: string;
};

const navigation = [
  ['⌂', 'Overview', '/'],
  ['♙', 'Contacts', '/contacts'],
  ['J', 'Jobs', '/jobs'],
  ['▤', 'Campaigns', '/campaigns'],
  ['◷', 'Automation', '/automation'],
  ['↩', 'Replies', '/replies'],
  ['▥', 'Analytics', '/analytics']
] as const;

export default function Contacts() {
  const [rows, setRows] = useState<Contact[]>([]);
  const [search, setSearch] = useState('');
  const [emails, setEmails] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  async function load() {
    try {
      const response = await fetch(`/api/contacts?search=${encodeURIComponent(search)}`);
      const data = await response.json() as { contacts: Contact[]; error?: string };
      if (!response.ok) throw new Error(data.error || 'Could not load contacts.');
      setRows(data.contacts);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'API unavailable.');
    }
  }

  useEffect(() => {
    void load();
  }, [search]);

  async function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const file = new FormData(form).get('file');
    if (!(file instanceof File) || !file.size) return;

    setBusy(true);
    setMessage('');
    const formData = new FormData();
    formData.append('file', file);
    try {
      const response = await fetch('/api/contacts/import', { method: 'POST', body: formData });
      const data = await response.json() as ImportResult;
      if (!response.ok) throw new Error(data.error || 'Could not import contacts.');
      setMessage(`Import complete · ${data.imported} added · ${data.duplicates} duplicates · ${data.invalid} invalid`);
      await load();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not import contacts.');
    } finally {
      setBusy(false);
      form.reset();
    }
  }

  async function pasteEmails(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setMessage('');
    try {
      const response = await fetch('/api/contacts/paste', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ emails })
      });
      const data = await response.json() as ImportResult;
      if (!response.ok) throw new Error(data.error || 'Could not save email addresses.');
      const invalidExamples = data.invalidEmails?.length
        ? ` · invalid examples: ${data.invalidEmails.join(', ')}${data.invalid > data.invalidEmails.length ? ', …' : ''}`
        : '';
      setMessage(`Paste complete · ${data.imported} added · ${data.duplicates} duplicates · ${data.invalid} invalid${invalidExamples}`);
      setEmails('');
      await load();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not save email addresses.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="shell">
      <aside className="sidebar">
        <Link className="brand" href="/">
          <span className="logo">↗</span>ColdReach<span style={{ color: 'var(--accent)' }}>.</span>
        </Link>
        <div className="eyebrow">WORKSPACE</div>
        <nav className="nav">
          {navigation.map(([icon, label, url]) => (
            <Link key={url} className={url === '/contacts' ? 'active' : ''} href={url}>
              <span className="nav-icon">{icon}</span>{label}
            </Link>
          ))}
        </nav>
        <div className="side-bottom">
          <span className="status-dot" /> <b className="small">Workspace ready</b>
          <p>Review contacts before enrolling them.</p>
        </div>
      </aside>

      <main className="main">
        <header className="topbar">
          <div>
            <div className="crumb">Workspace / Contacts</div>
            <h1 className="page-title">Contacts</h1>
          </div>
          <div className="top-actions">
            <span className="pill">Import · Search · Filter</span>
            <div className="avatar">CR</div>
          </div>
        </header>

        <div className="page-head">
          <div>
            <h2 style={{ fontSize: 16, margin: 0 }}>Contact directory</h2>
            <p>Import a CSV or paste multiple addresses. Duplicates are skipped automatically.</p>
          </div>
        </div>

        {message && (
          <div className={`notice ${/unavailable|invalid|error|failed/i.test(message) ? 'error' : ''}`}>
            {message}
          </div>
        )}

        <div className="card" style={{ marginBottom: 16 }}>
          <div className="card-head">
            <h2>Import contacts</h2>
            <span className="badge">CSV · Max 5 MB</span>
          </div>
          {/* Browser extensions may inject attributes into form controls before hydration. */}
          <form onSubmit={upload} className="toolbar">
            <input className="input" style={{ maxWidth: 360 }} type="file" name="file" accept=".csv,text/csv" required suppressHydrationWarning />
            <button className="btn primary" disabled={busy} suppressHydrationWarning>{busy ? 'Importing…' : '↑ Import CSV'}</button>
            <a className="btn" href="/sample-contacts.csv" download>Download sample CSV</a>
          </form>
          <p className="small muted">
            Required header: email. Optional: firstName, lastName, company, jobTitle, source. Existing email addresses are skipped.
          </p>
        </div>

        <div className="card" style={{ marginBottom: 16 }}>
          <div className="card-head">
            <h2>Paste email addresses</h2>
            <span className="badge">One by one</span>
          </div>
          <form onSubmit={pasteEmails}>
            <textarea
              className="input"
              rows={5}
              style={{ width: '100%', minHeight: 110, resize: 'vertical' }}
              placeholder={'Paste one email per line, or separate addresses with commas or semicolons:\nrecruiter@example.com\njobs@example.org'}
              value={emails}
              onChange={event => setEmails(event.target.value)}
              aria-label="Email addresses to add"
              suppressHydrationWarning
            />
            <div className="toolbar" style={{ marginTop: 12 }}>
              <button className="btn primary" disabled={busy || !emails.trim()} suppressHydrationWarning>
                {busy ? 'Saving…' : '＋ Save email addresses'}
              </button>
              <span className="small muted">Valid addresses are saved individually; existing addresses are skipped.</span>
            </div>
          </form>
        </div>

        <div className="card">
          <div className="card-head">
            <h2>All contacts <span className="badge">{rows.length}</span></h2>
            <input
              className="input"
              style={{ maxWidth: 260 }}
              placeholder="Search name, email, company…"
              value={search}
              onChange={event => setSearch(event.target.value)}
              suppressHydrationWarning
            />
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr><th>CONTACT</th><th>COMPANY</th><th>SOURCE</th><th>STATUS</th></tr>
              </thead>
              <tbody>
                {rows.map(contact => (
                  <tr key={contact.id}>
                    <td>
                      <div className="contact-cell">
                        <div className="mini-avatar">{(contact.first_name || contact.email).slice(0, 1).toUpperCase()}</div>
                        <div>
                          <div>{[contact.first_name, contact.last_name].filter(Boolean).join(' ') || 'Unknown contact'}</div>
                          <div className="muted small">{contact.email}</div>
                        </div>
                      </div>
                    </td>
                    <td>{contact.company || '—'}<div className="muted small">{contact.job_title}</div></td>
                    <td>{contact.source}</td>
                    <td>
                      <span className={`badge ${contact.suppressed || contact.status !== 'active' ? 'bad' : 'good'}`}>
                        {contact.suppressed ? 'suppressed' : contact.status}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!rows.length && (
              <div className="empty">
                <strong>No contacts found</strong>
                Paste email addresses or import a CSV to get started.
              </div>
            )}
          </div>
        </div>
        <p className="footer-note">Importing does not send email. Only active, non-suppressed contacts can be added to a campaign.</p>
      </main>
    </div>
  );
}
