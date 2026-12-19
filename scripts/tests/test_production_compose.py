"""B174-01: production compose + Caddyfile.production safety checks.

Uses `docker compose config --format json` when the docker CLI exists (no daemon
needed); otherwise falls back to text checks so the test also runs in cloud sessions.
"""
import json
import os
import pathlib
import re
import shutil
import subprocess
import tempfile
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[2]
COMPOSE = (ROOT / "docker-compose.production.yml").read_text()
CADDY = (ROOT / "Caddyfile.production").read_text()


def rendered():
    if not shutil.which("docker"):
        return None
    with tempfile.TemporaryDirectory() as d:
        dp = pathlib.Path(d)
        (dp / "secrets").mkdir()
        for n in ("production.env", "storefront.env", "secrets/postgres_password", "secrets/redis_password"):
            (dp / n).write_text("")
        (dp / "docker-compose.production.yml").write_text(COMPOSE)
        env = dict(os.environ, SHOP_DOMAIN="shop.example", API_DOMAIN="api.example", ACME_EMAIL="o@example.com", DEPLOY_UID="1000", DEPLOY_GID="1000")
        r = subprocess.run(["docker", "compose", "-f", "docker-compose.production.yml", "--profile", "tools",
                            "--profile", "backup", "config", "--format", "json"],
                           cwd=d, env=env, capture_output=True, text=True)
        if r.returncode != 0:
            raise AssertionError("docker compose config failed: " + r.stderr[-400:])
        return json.loads(r.stdout)


class ProductionCompose(unittest.TestCase):
    def test_config_valid_and_services(self):
        cfg = rendered()
        if cfg is None:
            self.skipTest("docker CLI not installed; text checks below still run")
        self.assertEqual(set(cfg["services"]), {"preflight", "caddy", "backend", "worker", "migrate",
                                                "storefront", "postgres", "redis", "backup"})

    def test_only_caddy_publishes_ports(self):
        cfg = rendered()
        if cfg:
            pub = {n for n, s in cfg["services"].items() if s.get("ports")}
            self.assertEqual(pub, {"caddy"})
        self.assertEqual(len(re.findall(r"^\s+ports:", COMPOSE, re.M)), 1)
        self.assertNotRegex(COMPOSE, r"\"?\d+:(5432|6379)")

    def test_data_network_internal(self):
        self.assertRegex(COMPOSE, r"data: \{ internal: true \}")
        self.assertRegex(COMPOSE, r"app: \{ internal: true \}")

    def test_preflight_gates_backend_and_worker(self):
        cfg = rendered()
        if cfg:
            for n in ("backend", "worker", "migrate"):
                self.assertEqual(cfg["services"][n]["depends_on"]["preflight"]["condition"],
                                 "service_completed_successfully")
        self.assertIn("preflight: { condition: service_completed_successfully }", COMPOSE)

    def test_images_pinned_by_digest(self):
        for line in re.findall(r"^\s+image: (\S+)", COMPOSE, re.M):
            if line.startswith("${"):
                continue  # built from this repo (Dockerfiles), tag chosen at build time
            self.assertIn("@sha256:", line)

    def test_no_secret_values_in_compose(self):
        self.assertNotRegex(COMPOSE, r"(sk_live|sk_test|whsec_|JWT_SECRET=|POSTGRES_PASSWORD:\s+\S)")
        self.assertIn("POSTGRES_PASSWORD_FILE", COMPOSE)

    def test_worker_server_split(self):
        self.assertIn("MEDUSA_WORKER_MODE: server", COMPOSE)
        self.assertIn("MEDUSA_WORKER_MODE: worker", COMPOSE)

    def test_hardening(self):
        self.assertGreaterEqual(COMPOSE.count("no-new-privileges:true"), 6)
        self.assertEqual(COMPOSE.count("cap_add:"), 1)  # only Caddy: NET_BIND_SERVICE
        self.assertIn("cap_add: [NET_BIND_SERVICE]", COMPOSE)

    def test_restart_and_healthchecks(self):
        self.assertGreaterEqual(COMPOSE.count("restart: unless-stopped"), 5)
        self.assertIn("service_healthy", COMPOSE)


class ProductionCaddy(unittest.TestCase):
    def test_hsts_without_include_subdomains(self):
        self.assertIn("Strict-Transport-Security", CADDY)
        self.assertNotIn("includeSubDomains", CADDY)
        self.assertNotIn("preload", CADDY)

    def test_admin_path_restricted_and_api_off(self):
        self.assertIn("admin off", CADDY)
        self.assertIn("not remote_ip {$ADMIN_ALLOW_CIDRS:127.0.0.1/32}", CADDY)
        self.assertIn("respond @admin_denied", CADDY)
        self.assertIn("path_regexp", CADDY)
        self.assertIn("(?i:app|admin|auth/user)", CADDY)  # IR-W2-226 H1
        self.assertNotIn("65534", COMPOSE.split("preflight:")[1].split("caddy:")[0])  # M1: file owner, not nobody
        self.assertIn("DEPLOY_UID", COMPOSE)

    def test_log_privacy_and_hosts_from_env(self):
        for needle in ("request>headers>Cookie delete", "request>headers>Authorization delete",
                       "replace token REDACTED", "{$SHOP_DOMAIN}", "{$API_DOMAIN}"):
            self.assertIn(needle, CADDY)
        self.assertNotIn("auto_https off", CADDY)


if __name__ == "__main__":
    unittest.main()
