# Leave a Message ✈️

**Say "see you soon" before they board.** A funny farewell wall for the colleague who is leaving: write a line, doodle a moustache on your selfie, slap a stamp on it. Everything stays sealed until departure day.

- Message, drawing, selfie and stamp on one card
- One-click joke ideas
- Ask for a space with a short form; the host accepts by passing on a code
- Three secret links, no accounts
- Self-hosted: one small VPS, Docker, automatic HTTPS

## Run locally (Node 24 or later)

```bash
npm install
```

```bash
npm start
```

Open http://127.0.0.1:3100. Tests: `npm test`.

## Deploy on a VPS

You need a VPS with Docker and the Compose plugin, ports 80 and 443 open, and a domain whose DNS A record points to it.

1. On the VPS, get the code:

```bash
git clone https://github.com/pejmang/leave-a-message.git
```

2. On the VPS, in `leave-a-message/`, create the settings file, then fill in `DOMAIN` and the email settings (`MAIL_TO`, plus either `HOSTINGER_MAIL_TOKEN` or `SMTP_*`). Each request for a space is emailed to `MAIL_TO` with a code; send that code to the person asking and they enter it on the first page to open the space:

```bash
cp .env.example .env
```

3. Start. Caddy obtains the HTTPS certificate by itself.

```bash
docker compose up -d --build
```

Update later with `git pull`, then `docker compose up -d --build`.

Backup (writes into the `data` volume; copy it off the server to be safe):

```bash
docker compose exec app node backup.js
```

## Good to know

- A request keeps the name, email and phone of the person asking (and the optional photo and reason) on your server; it is deleted with the farewell, or after 30 days if the code is never used.
- Each farewell has three secret links: team, person leaving, organiser. Anyone holding a link can use it. The organiser gets them back by entering the code again on the first page.
- The team link shows the whole wall, so do not send it to the person leaving.
- With `ANTHROPIC_API_KEY` set, the person's name, destination and the inside jokes are sent to the Claude API to write suggestions (usage is billed). Without it, nothing leaves your server.
- Selfies are shrunk in the browser (which removes location data) and stored in the database. The camera needs HTTPS (or localhost). The organiser can remove any card.
- The pages load fonts from Google Fonts.
- Delete a farewell from the organiser link when it is over.

---

© Pejman GOHARI @ [ORBii](https://orbii.fr) · [MIT License](LICENSE)
