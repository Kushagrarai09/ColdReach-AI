# ColdReach AI

**A simple cold-email campaign manager built with Next.js, Node.js, PostgreSQL, Redis, and Gmail SMTP.**

ColdReach AI helps you keep contacts, write an email once, add one or many recipients, review the message, and send it through your connected Gmail account.

> **Project status:** Development MVP. Real SMTP sending is enabled when `DRY_RUN` is unset; set `DRY_RUN=true` to simulate sends while testing. Test with an email address you own. This project has not been production-hardened for bulk sending.

## What can I do with ColdReach AI?

- **Add contacts:** Enter contacts manually or import them from a CSV file.
- **Add many recipients at once:** Paste email addresses into the campaign recipient box. Separate them with new lines, commas, or semicolons.
- **Create an email campaign:** Write the subject and message once.
- **Personalize messages:** Use fields such as `{{firstName}}`, `{{company}}`, and `{{email}}` where contact details are available.
- **Preview before sending:** Review the campaign and its recipients.
- **Approve manually:** Save a draft and use the review-and-launch step when you are ready.
- **Process email jobs:** Redis and BullMQ handle queued email work in the background.
- **Manage campaigns:** The project includes scheduling/follow-up scaffolding, pause/resume controls, and retry handling.
- **Track activity:** View campaign and email activity in the dashboard.
- **Record replies:** Add replies manually in the Replies page to stop future follow-ups.
- **Manage opt-outs:** The project includes an unsubscribe endpoint and suppression-list functionality.

There are **no AI features** in this version.

## Screens / sections

The dashboard includes these areas:

| Section | What it is for |
| --- | --- |
| Dashboard | View an overview of campaign activity |
| Contacts | View, add, and import contacts |
| Campaigns | Create, review, and launch email campaigns |
| Automation | Manage campaign scheduling and follow-up settings |
| Replies | Record a reply manually |
| Analytics | Review available campaign and email activity |

## How sending to multiple email addresses works

You do not need a CSV file just to send to several people.

1. Open **Campaigns** in the dashboard.
2. Choose **New campaign**.
3. Enter a campaign name, subject, and message.
4. Find the manual recipient entry field.
5. Paste email addresses, for example:

   ```text
   hr@example.com
   careers@example.org
   recruiter@example.net
   ```

   You can also separate addresses with commas or semicolons.
6. Review the recipient list and message preview.
7. Save the campaign as a draft.
8. Review the campaign, then use **Review & launch** when ready.

The system is designed to queue a separate message for each recipient rather than expose all recipients in one shared To/CC line. Only email people you are permitted to contact, and respect opt-outs.

## Technology used

| Part | Technology | Simple explanation |
| --- | --- | --- |
| Web dashboard | Next.js, React, TypeScript | The pages and forms you use |
| Backend API | Node.js, Express, TypeScript | Receives requests from the dashboard |
| Database | PostgreSQL | Stores contacts, campaigns, and activity |
| Queue | Redis, BullMQ | Holds email jobs for background processing |
| Email | Nodemailer, Gmail SMTP | Connects to Gmail to send messages |
| Local services | Docker Compose | Starts PostgreSQL and Redis |

## Run the project on Windows

### 1. Install the required software

Install:

- [Node.js](https://nodejs.org/) (version 20 or newer)
- [Docker Desktop](https://www.docker.com/products/docker-desktop/)
- [Git](https://git-scm.com/downloads)

After installing, open PowerShell or the VS Code terminal and check:

```powershell
node --version
npm --version
docker --version
docker compose version
```

### 2. Download the project

Clone the repository:

```powershell
git clone https://github.com/Kushagrarai09/ColdReach-AI.git
cd ColdReach-AI
```

Or download the ZIP from GitHub and extract it.

### 3. Create your local environment file

In the project root, copy the example file:

```powershell
Copy-Item .env.example .env
```

Open `.env` and check the database, Redis, and Gmail settings. The example file contains the environment variable names and placeholder values used by the project.

**Keep your real `.env` file private. Never commit Gmail App Passwords or other secrets to GitHub.**

### 4. Start PostgreSQL and Redis

Make sure Docker Desktop is running, then run:

```powershell
docker compose up -d postgres redis
```

Check that the containers are running:

```powershell
docker compose ps
```

### 5. Install dependencies

From the main project folder:

```powershell
npm install
```

### 6. Create the database tables

Run:

```powershell
npm run db:init
```

Wait for the command to finish. If it fails, check that PostgreSQL is running and that your `DATABASE_URL` in `.env` matches the Docker configuration.

### 7. Start the application

Open **three separate terminals** in the project folder. Keep all three running.

**Terminal 1 — Backend API**

```powershell
npm run dev:api
```

**Terminal 2 — Email worker**

```powershell
npm run dev:worker
```

**Terminal 3 — Frontend dashboard**

```powershell
npm run dev:web
```

Open the dashboard:

**http://localhost:3000**

The API runs at:

**http://localhost:4000**

To stop a process, select its terminal and press `Ctrl + C`.

## Connect Gmail for sending

ColdReach AI uses Gmail SMTP for outgoing messages.

1. Sign in to the Gmail account you want to send from.
2. Enable 2-Step Verification in your Google Account.
3. Create an App Password if Google makes that option available for your account.
4. Follow Google's [App Password instructions](https://support.google.com/accounts/answer/185833).
5. Put the Gmail address and App Password into the corresponding variables in your root `.env` file. Use the exact variable names shown in `.env.example`.
6. Keep `DRY_RUN=true` while testing the application.

Do not use your normal Gmail password. Do not paste your App Password into source code, README files, screenshots, or chat messages. Some Google Workspace accounts may have administrator restrictions on App Passwords.

### First test: dry run

1. Keep `DRY_RUN=true`.
2. Start the API, worker, and dashboard.
3. Create a campaign using one test recipient you control.
4. Review the subject, body, and recipient.
5. Save the draft and use the review-and-launch step.
6. Check the worker terminal for the dry-run result.

A dry run checks the queue workflow; **it does not send a real email**.

### Send one real test email

Only after confirming that the SMTP settings and campaign content are correct:

1. Change `DRY_RUN=true` to `DRY_RUN=false` in `.env`.
2. Restart the API and worker so they load the new setting.
3. Create or review a campaign addressed to one mailbox you own.
4. Launch it manually.
5. Check the worker terminal and the recipient's inbox (including Spam).

An SMTP server accepting a message does not guarantee inbox delivery. Test one recipient before using a larger recipient list. Follow Gmail sending limits and applicable rules.

## Import contacts from CSV (optional)

Manual recipient entry is the main quick way to add recipients to a campaign. CSV import is also available when you already have a contact list.

The CSV importer expects `email`. These optional columns are supported:

- `firstName`
- `lastName`
- `company`
- `jobTitle`
- `source`

Example:

```csv
email,firstName,lastName,company,jobTitle,source
alex@example.com,Alex,Smith,Example Co,Recruiter,Google Docs
```

Open **Contacts** and use the CSV import option to import the file.

## Common problems

### The browser shows “Cannot GET /” at port 4000

Port 4000 is the backend API, not the dashboard. Open **http://localhost:3000** for the web application. Test an API route only if it is defined by the backend.

### The dashboard does not open

- Check that `npm run dev:web` is still running.
- Read the error in the frontend terminal.
- Confirm that port 3000 is not being used by another application.

### The dashboard cannot load data

- Check that `npm run dev:api` is running.
- Check the API URL configured for the web app (the example is in `apps/web/.env.example`).
- Look at the browser console and API terminal for the actual error.

### Database connection fails

Run:

```powershell
docker compose ps
docker compose logs postgres
```

Check the database URL and credentials in `.env`.

### Redis or worker connection fails

Run:

```powershell
docker compose logs redis
```

Make sure Redis is running and the worker is using the correct Redis URL from `.env`.

### Gmail authentication fails

- Check the Gmail address and App Password.
- Confirm that 2-Step Verification is enabled.
- Check whether your account or Workspace administrator allows App Passwords.
- Never use your regular Gmail password.

## Current limitations and production checklist

This is a **development MVP**, not a production-ready bulk email service. Important limitations:

- Replies are recorded manually in the Replies page. Gmail inbox reply synchronization is not implemented.
- Gmail SMTP sends outgoing messages; SMTP does not read replies from your inbox.
- Bounce and provider delivery-event integrations need further work before delivery analytics can be treated as authoritative.
- Authentication, authorization, tenant isolation, and production-grade secret management need to be added.
- Unsubscribe and suppression behaviour must be fully tested before any real outreach.
- Reliability, idempotency, migrations, monitoring, and end-to-end tests need further hardening.

Before contacting real recipients, make sure you have an appropriate legal basis, identify yourself clearly, respect unsubscribe requests, and follow your email provider's policies. Do not use this project to send unsolicited bulk spam or bypass sending limits.

## Project structure

```text
ColdReach-AI/
├── apps/
│   ├── web/          # Next.js dashboard
│   ├── api/          # Express backend API
│   └── worker/       # Background email worker
├── db/
│   └── schema.sql    # PostgreSQL database tables
├── scripts/
│   └── init-db.mjs   # Database setup script
├── docker-compose.yml
├── package.json
├── .env.example
└── README.md
```

## Useful links

- **Repository:** https://github.com/Kushagrarai09/ColdReach-AI
- **Node.js:** https://nodejs.org/
- **Docker Desktop:** https://www.docker.com/products/docker-desktop/
- **Google App Password help:** https://support.google.com/accounts/answer/185833

---

Built as a learning and development project. AI features are intentionally not included yet.
