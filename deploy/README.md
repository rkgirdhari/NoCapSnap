# CapSnap deploy kit (W3b)

Puts the CapSnap server on the ZAP VPS behind nginx: the one already serving the box's other
sites, or a fresh one (see "A freshly installed box"). Built for the conventions in the owner's
ZAP VPS docs; the reasons for each choice are in
`../.hcc-nocapsnap/protocol/W3-PROPOSAL-hosted-feedback-slice.md` ("D4 intake").

| File | Runs where | What it does |
|---|---|---|
| `preflight.sh` | the box, as root | Read-only checks: architecture, OS, systemd, nginx, ports, disk, DNS. Changes nothing |
| `install.sh` | the box, as root | First install, and safe re-runs. See its header for the options |
| `smoke.sh` | your own computer | Checks the live site from outside: TLS, redirect, headers, upload limit, exposure |
| `publish.sh` | Actions runner | Uploads verified binary + shell artifacts and the kit over pinned SSH |
| `activate-staged.sh` | the box, as root | Verifies checksums, safely stages static files, then activates the existing Rust release and shell |
| `web-activate.sh` | the box, as root | Atomic web switch; tests nginx, checks HTTPS paths, restores only CapSnap on failure |
| `render-web-site.py`, `nginx/web-shell.locations.in` | the box | Replaces only CapSnap HTTPS locations, preserving the site's TLS and HTTP configuration |
| `web-rehearsal.sh` | CI or a test box, as root | Private nginx/TLS rehearsal of success and nginx-test, reload and health failure rollback |
| `bin/capsnap-release` | the box (installed to `/usr/local/sbin`) | Switch releases, check health, switch back if a release fails |
| `bin/capsnapctl` | the box (installed to `/usr/local/sbin`) | Admin commands (restaurants, staff, menus) as the service user |
| `systemd/`, `nginx/`, `capsnap.env.in` | templates | Used by `install.sh` |

## Layout on the box

| Path | Holds | Notes |
|---|---|---|
| `/var/www/capsnap/releases/<UTC time>-<id>/capsnap-server` | Binaries, newest 5 kept | `current` and `previous` are symlinks |
| `/var/www/capsnap/web-releases/<UTC time>-<id>/` | Only production Svelte static output | `web-current` is switched with an atomic rename, independently of the binary |
| `/var/www/capsnap/web-rollbacks/<time>-<random>/` | Prior CapSnap site file and prior web symlink | Root-only snapshots; `web-rollback` points to the latest successful transaction's snapshot |
| `/var/lib/capsnap/` | The SQLite database and photos | Owned by `capsnap`, mode 0700. **Never** inside `/var/www/capsnap` |
| `/etc/capsnap/capsnap.env` | Settings: guest-link base URL, bind address, data directory | `root:capsnap` 0640 |
| `/etc/systemd/system/capsnap.service` | The sandboxed service | Runs as `capsnap`, not root |
| `/etc/systemd/journald@capsnap.conf` | Log retention: 30 days (Spec §6) | Only CapSnap's logs; the rest of the box is unchanged |
| `/etc/nginx/sites-available/capsnap.conf` | The two `server` blocks for the guest domain | Only nginx faces the internet |

The server listens on `127.0.0.1:8090` only. Don't open that port in `ufw`.

## A freshly installed box

For a new or reinstalled Ubuntu 24.04 LTS or Debian 12 server, before "First install". The commands run as
root on the box unless marked otherwise.

1. **Log in with a key, from your own computer.**
   1. Make a key once (Windows PowerShell, macOS or Linux): `ssh-keygen -t ed25519`. Give it a passphrase.
   2. Put the public half on the box, if the provider's panel didn't. In PowerShell:

      ```powershell
      type $env:USERPROFILE\.ssh\id_ed25519.pub | ssh root@<box> "umask 077; mkdir -p ~/.ssh; cat >> ~/.ssh/authorized_keys"
      ```

   3. If `ssh` warns that the host key changed after a reinstall, that's expected once. Run
      `ssh-keygen -R <box>` and connect again.
2. **Updates, and the packages the kit needs.**

   ```bash
   apt update && apt full-upgrade -y
   apt install -y nginx certbot ufw unattended-upgrades age
   dpkg-reconfigure -plow unattended-upgrades     # answer Yes: security updates install themselves
   ```

3. **Firewall: SSH, http and https only.** If SSH listens on a port other than 22, allow that port instead
   before enabling, or you will lock yourself out.

   ```bash
   ufw allow 22/tcp && ufw allow 80/tcp && ufw allow 443/tcp && ufw enable    # answer y
   ```

4. **Key-only logins.** First, in a second window, check that `ssh root@<box>` logs in with the key and no
   password. Then:

   ```bash
   printf '%s\n' 'PasswordAuthentication no' 'KbdInteractiveAuthentication no' \
     'PermitRootLogin prohibit-password' > /etc/ssh/sshd_config.d/10-key-only.conf
   sshd -t && systemctl restart ssh
   ```

   Keep the first window open until a new login with the key works.

## First install

1. **Preflight.** Copy this folder to the box and run it, then send the output back. It
   contains no passwords, keys or IP addresses.

   ```bash
   scp -r deploy root@<box>:/root/capsnap-deploy
   ssh root@<box> /root/capsnap-deploy/preflight.sh            # later: preflight.sh <domain>
   ```

2. **DNS (G1).** Point an A record for the guest domain at the box, then re-run
   `preflight.sh <domain>` until DNS shows OK.

3. **The binary.**
   1. Open the repository's **Actions** tab, then the latest green **CapSnap server** run.
   2. Download the `capsnap-server-x86_64-linux-musl` artifact.
   3. Check it with `sha256sum -c capsnap-server.sha256`.
   4. Copy `capsnap-server` into `/root/capsnap-deploy/` on the box.

4. **Install.** This gets a Let's Encrypt certificate through the existing nginx. If certbot has
   no account on the box yet, add `--email`.

   ```bash
   ssh root@<box> /root/capsnap-deploy/install.sh --domain <domain> --binary /root/capsnap-deploy/capsnap-server
   ```

5. **Smoke test** from your own computer (Linux, macOS, WSL or Git Bash): `./smoke.sh <domain>`.
   Every line should say PASS.

6. **Test data only (R1).** Create a restaurant and an admin to try the app with. Don't use a
   real restaurant until the W4 backup restore drill has passed.

   ```bash
   capsnapctl create-org <slug> "<Name>"
   capsnapctl create-location <slug> "<Location>" Europe/Berlin     # prints the location id
   read -rs PW && printf '%s\n' "$PW" | capsnapctl create-staff <slug> <login> "<Name>" admin <location-id>
   ```

   In the app, go to Settings and sign in, with `https://<domain>` as the server.

## Later releases (GitHub Actions)

The `deploy` job in `.github/workflows/capsnap-server.yml` runs only when you start it:
**Actions → CapSnap server → Run workflow** on `main`, with **deploy** ticked. It uploads
the new binary and production shell, runs the existing `capsnap-release activate`, then
`web-activate.sh`, and runs `smoke.sh` against the domain. Each activation has its own rollback:
a failing binary is restored by `capsnap-release`; a failing web activation restores the old
web symlink and CapSnap site. A web failure does not automatically undo a healthy Rust release.
All existing backup, restore and binary-failure rehearsals still gate deployment.

The `web` job uses Node 22, reads the exact pnpm version from `app/package.json`, installs with
the frozen lockfile, runs `pnpm check` and `pnpm build`, and publishes **capsnap-web-shell**:
`capsnap-web.tar.gz` plus `capsnap-web.tar.gz.sha256`. Only `app/build/` is archived; no source,
`.env`, private state or `node_modules` belongs in the artifact. Changes to `app/**` trigger the
workflow too. Both artifact checksums are verified before upload and again on the VPS.

It needs these repository settings:

- **Secrets:**
  - `VPS_HOST`, `VPS_PORT`, `VPS_USER` and `VPS_DEPLOY_KEY`: the same ones your other deploys use.
  - `VPS_KNOWN_HOSTS`: the box's host key, so the workflow never trusts an impostor. On the box,
    run `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub`. On your computer, run
    `ssh-keyscan -p <port> -t ed25519 <host>`. Check that the scanned key's fingerprint matches
    the box's, then store that line as the secret.
- **Variable:** `CAPSNAP_DOMAIN`, the guest domain.
- **Environment (optional):** `capsnap-production`, with you as a required reviewer, if you want
  to approve each deploy.

## Production web shell and rollback

The intended production origin is `https://nocapsnap.hammurabi.click`. Set `CAPSNAP_DOMAIN` to
the **existing** host in `/etc/capsnap/capsnap.env`; activation refuses a different host rather
than changing `CAPSNAP_PUBLIC_BASE_URL` or invalidating guest QRs. It reads the Rust loopback
upstream from `CAPSNAP_BIND`. The VPS also needs Python 3, `flock`, nginx,
curl and the existing `capsnap-release` install. A non-root SSH user needs passwordless sudo for
the deployment script. Secret-list access returning HTTP 403 does not prove the secrets are
missing: an administrator must confirm them in Actions settings. Dispatch through the API also
requires a token permitted to write Actions; no new application secret is needed by this kit.

First install stays compatible: until a shell is explicitly activated, the existing root proxy
continues serving Rust. Re-running `install.sh` after activation preserves shell routes and all
existing backup timer, public-key, service and release installation behavior.

The activated HTTPS site serves `/` from `index.html`, public `/restaurant` and `/guest` from
their prerendered `.html`/`index.html` output (or the exact route's `200.html` fallback), and real
typed deep routes from the emitted files. Unknown URLs receive **HTTP 404**, optionally with the
Svelte error-shell body, rather than a misleading blanket SPA HTTP 200. `/api/`, `/g/` and the
live `/privacy` policy remain Rust proxies on the same origin; `/g` redirects to `/g/`. Existing
certificate paths, TLS directives, HTTP/ACME routing and proxy headers are retained. No unrelated
site, global nginx config, guest base URL, database or systemd service is changed by web activation.
Only `/_app/immutable/` receives immutable year-long caching; HTML and other static files get
`Cache-Control: no-cache`, HSTS and privacy/security headers. Rust's own CSP remains authoritative
for its proxied portal and policy.

The web script takes a lock, snapshots **only** the CapSnap site and current web symlink, stages
the new site file in the same directory, atomically replaces the web link, runs the full `nginx -t`
**before** any reload, then verifies TLS and `/`, `/restaurant`, `/guest`, `/api/v1/health`, `/g/`,
`/g`, `/privacy`, an immutable asset and an unknown URL. A failed config test, reload or health
check restores that snapshot. There can be a brief transition between the file/link switch and
nginx reload; failed tests never reload a rejected configuration.
Web activation also refuses while the existing data directory contains `BACKUP_FAILED`;
web rollback remains available, just like binary rollback.

Keep a current copy of this `deploy/` kit on the VPS for manual recovery. Commands below run as
root from that folder (or prefix them with `sudo`):

```bash
./web-activate.sh status
./web-activate.sh rollback                         # previous site's config + previous web symlink
./web-activate.sh rollback /var/www/capsnap/web-rollbacks/<snapshot>
./web-activate.sh activate /var/www/capsnap/web-releases/<release> --domain nocapsnap.hammurabi.click
capsnap-release rollback                          # separate: undo the Rust binary only
./smoke.sh nocapsnap.hammurabi.click
```

Rollback to the first activation's snapshot removes `web-current` and restores the proxy-only
site. Do not delete a web release referenced by the current link or any snapshot you may restore.
Web releases and snapshots are intentionally not auto-pruned. After a verified rollout, prune only
unreferenced old web releases/snapshots manually; the existing binary tool keeps its own five-release
policy. If a script reports **CRITICAL** during restore, do not reload blindly: inspect the saved
`site.path`, `site.conf` and `web-current` in the named root-only snapshot, restore those two items,
run `nginx -t`, then reload nginx. Never replace `/etc/nginx/nginx.conf` or another vhost to recover.

For a focused rehearsal without touching any installed vhost: `sudo ./web-rehearsal.sh`, or add a
downloaded `capsnap-web.tar.gz` as its argument to test that exact production artifact.

## Running it

| Task | Command (on the box, as root) |
|---|---|
| Health and releases | `capsnap-release status` |
| Undo the last release | `capsnap-release rollback` |
| Server logs (30 days) | `journalctl --namespace=capsnap` |
| Start and stop messages | `journalctl -u capsnap` |
| A lost phone | `capsnapctl revoke-sessions <login>` |
| A staff member asks for their data to be removed | `capsnapctl remove-staff <login>`: anonymises the account, deletes its sessions, keeps their captures |
| Restart | `systemctl restart capsnap` |

## Backups (W4a: copy 1 of 3)

A daily timer takes a consistent snapshot of the database and photos, encrypts it with `age`, and keeps it in
`/var/lib/capsnap-backup` for 30 days (photos live 30 days too, Spec §6). Copies 2 and 3 are W4b.

Photos never change, so each is encrypted **once** into `pool/<sha256>.age`; the daily `snapshot-*.tar.age` holds the
database and manifest and refers to the pool's photos by hash (`refs/` records which snapshot needs which). A pool
photo no kept snapshot needs is deleted, so photos removed by retention leave the backups within the 30 days.
**Copy the whole directory** (archives, `pool/`, `refs/`) to copies 2 and 3; `rsync -a` sends only what is new.

- **The box holds only the public key.** Make the key pair on **your own computer**, never on the box:
  `age-keygen -o capsnap-backup-key.txt` prints the public key (`age1…`). Put that one line in
  `/etc/capsnap/backup.recipients` (`root:capsnap`, 0640), then re-run `install.sh` to enable the timer.
  Store `capsnap-backup-key.txt` in two places off the box. **Lose it and every backup is unreadable.**
- **Check it:** `capsnap-backup status` (exit 1 if the last good backup is older than 36 hours or the last run
  failed). Run one now: `systemctl start capsnap-backup.service`; logs: `journalctl --namespace=capsnap`.
- **If a backup fails,** `/var/lib/capsnap/BACKUP_FAILED` appears: the hourly retention job, `capsnapctl retention`
  and `capsnap-release activate` all refuse until the next good run removes it (Spec §7). `rollback` still works.
- **Restore** (on your computer or any Ubuntu box, with the private key and the `capsnap-server` binary):

  ```bash
  sha256sum -c snapshot-<time>.tar.age.sha256            # first, with both files in one directory
  age -d -i capsnap-backup-key.txt snapshot-<time>.tar.age | tar -xf -
  capsnap-server verify-backup snapshot-<time>
  mkdir pool; for f in pool-from-the-backup-directory/*.age; do         # photos, decrypted once, named by hash
      age -d -i capsnap-backup-key.txt "$f" > "pool/$(basename "${f%.age}")"; done
  capsnap-server restore-backup snapshot-<time> /var/lib/capsnap-restored --pool pool   # empty or new directory only
  ```

  The restore checks every photo in `pool` against the hash in the manifest before it writes anything. A snapshot
  made before 2026-10-04 holds its own photos and needs no `--pool`.

  It prints what came back (organizations, captures, photos). Photos retention had already removed stay gone.
  Restoring onto the live box is a deliberate manual step: stop `capsnap`, move the old data aside, restore into
  `/var/lib/capsnap`, fix ownership to `capsnap`, start `capsnap`.

## Rules that keep this safe

- **Database migrations must be additive** (new tables, new nullable columns). An older binary
  starts on a newer schema, which is what makes `capsnap-release rollback` safe. A migration
  that drops or renames something needs its own plan.
- **Never change `CAPSNAP_PUBLIC_BASE_URL` casually.** Every guest QR already shown points there.
  `install.sh` refuses to change it.
- **Backups:** copy 1 is on the same disk (see "Backups"); copies 2 and 3 and the restore drill are W4b.
  Until then, test data only.
