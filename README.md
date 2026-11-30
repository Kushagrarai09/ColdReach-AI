# ColdReach AI

**A simple job application and email outreach manager built with Next.js, Node.js, PostgreSQL, Redis, and Gmail SMTP.**

ColdReach AI helps you track job applications, prepare personalized recruiter or application emails, review each message, and send it through your connected Gmail account.

> **Project status:** Development MVP. There is no dry-run mode: confirming **Send campaign** sends real email through Gmail SMTP. Test only with an email address you own. This project has not been production-hardened for bulk sending.
>
> **Internal-use only:** This project has no sign-in. The API binds to loopback and rejects cross-origin write requests. Do not expose it to your network or the public internet.

## What can I do with ColdReach AI?

- **Add contacts:** Paste multiple email addresses or import them from a CSV file.
- **Track job applications:** Save the company, role, recruiter, recipient email, job link, application date, and outcome.
- **Write job emails:** Start from an application or recruiter-introduction template, personalize it, preview it, and approve it before sending.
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
| Jobs | Track applications and prepare one-to-one job emails |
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
8. Review the campaign, then use **Send campaign** and confirm the prompt when ready. This sends real email.

The system is designed to queue a separate message for each recipient rather than expose all recipients in one shared To/CC line. Only email people you are permitted to contact, and respect opt-outs.

## Track and email job applications

1. Open **Jobs** and add the company, role, recruiter/contact, recipient email, job link, and application date.
2. Choose **Job application** or **Recruiter introduction**. Edit the subject and body templates as needed.
3. Optionally select a PDF resume (up to 10 MB). It is stored outside the web app and attached only to that application's first email.
4. Use the live preview to check how `{{firstName}}`, `{{company}}`, `{{jobTitle}}`, `{{email}}`, and `{{jobUrl}}` render.
5. Save the application as a draft. Drafts are not sent automatically.
6. Use **Preview & approve**, review the saved message and attachment, and approve it.
7. Click **Send application** and confirm the recipient. The worker sends one email and updates the application status.
8. For a sent application, preview and explicitly approve one scheduled follow-up. It is cancelled when a reply or outcome is recorded in the app.
9. Record later outcomes such as **Replied**, **Interview**, or **Rejected** from the Jobs page.

The send action uses real Gmail SMTP. A provider-accepted message is not proof of inbox delivery; check the recipient mailbox and follow the employer's application instructions.
Job applications are one-to-one messages, not a bulk-campaign workflow. Follow each employer's instructions and avoid repetitive follow-ups. Inbox reply detection is not included; record replies manually in Jobs or Replies.

Resume PDFs use private local filesystem storage by default, outside the repository, and are managed through the local app. Set `RESUME_STORAGE_DIR` in `.env` to override the location; the configured directory must remain outside the project. SMTP credentials remain server-side in `.env` and are never returned by the API.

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
6. Sending is controlled in the application: saving a draft does not send anything, and confirming **Send campaign** sends real email.

Do not use your normal Gmail password. Do not paste your App Password into source code, README files, screenshots, or chat messages. Some Google Workspace accounts may have administrator restrictions on App Passwords.

### Test with your own mailbox

1. Make sure Gmail SMTP credentials are valid.
2. Start the API, worker, and dashboard.
3. Create a campaign using only a test recipient you control.
4. Review the subject, body, and recipient.
5. Save the draft, then click **Send campaign** and confirm the real send.
6. Check the worker terminal and the recipient's inbox (including Spam).

An SMTP server accepting a message does not guarantee inbox delivery. Test one recipient before using a larger recipient list. Follow Gmail sending limits and applicable rules.

## Add contacts by paste or CSV

Manual recipient entry is the main quick way to add recipients to a campaign. You can also save addresses to your Contacts directory or import them from a CSV.

To save addresses directly to the Contacts directory, open **Contacts**, paste one email address per line (or separate addresses with commas or semicolons), then select **Save email addresses**. Valid addresses are added individually; existing addresses are skipped and invalid entries are reported. This does not send email.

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

## Contributing

Contributions are welcome, including bug fixes, documentation, tests, and UI improvements. For a larger change, [open an issue](https://github.com/Kushagrarai09/ColdReach-AI/issues/new) first. Small, focused fixes can go directly to a pull request.

### Make your first pull request

1. Fork this repository on GitHub.
2. Replace `YOUR-GITHUB-USERNAME` with your GitHub username, then clone your fork and add the main repository as `upstream`:

   ```powershell
   git clone https://github.com/YOUR-GITHUB-USERNAME/ColdReach-AI.git
   cd ColdReach-AI
   git remote add upstream https://github.com/Kushagrarai09/ColdReach-AI.git
   ```

3. Create a branch for your change:

   ```powershell
   git checkout -b feat/short-description
   ```

4. Follow [the local setup instructions](#run-the-project-on-windows), then make a focused change.
5. Run the project build from the repository root:

   ```powershell
   npm run build
   ```

   If you change the database schema, also validate it against your local development database with `npm run db:init`.
6. Commit and push your branch:

   ```powershell
   git add .
   git status
   git diff --cached --check
   git commit -m "Describe your change"
   git push -u origin feat/short-description
   ```

7. [Open a pull request](https://github.com/Kushagrarai09/ColdReach-AI/pulls) and select `main` as the base branch.

### Pull request checklist

- Explain the problem and what your change does; link a related issue if there is one.
- Include the checks you ran and their results. For UI changes, add a screenshot when useful.
- Mention database, environment-variable, or email-sending behavior changes.
- Keep secrets, `.env` files, real recipient lists, and personal data out of commits and screenshots.
- Email sending is real: do not send test messages to anyone except an address you control.

This project is internal-use and local-only; do not expose a development instance to the public internet.

## Current limitations and production checklist

This is a **development MVP**, not a production-ready bulk email service. Important limitations:

- Replies are recorded manually in the Replies page. Gmail inbox reply synchronization is not implemented.
- Gmail SMTP sends outgoing messages; SMTP does not read replies from your inbox.
- Bounce and provider delivery-event integrations need further work before delivery analytics can be treated as authoritative.
- There is no sign-in or user isolation. Keep the app on the local machine; add authentication and authorization before any network or multi-user deployment.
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

## License

There is currently no `LICENSE` file in this repository. A license must be chosen and added before others can rely on permission to reuse or redistribute the project.

---

Built as a learning and development project. AI features are intentionally not included yet.
