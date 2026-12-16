"use client";

import { FormEvent, useState } from "react";
import { useRouter } from "next/navigation";

export default function CreateTenantPage() {
  const router = useRouter();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setBusy(true);
    try {
      const name = String(new FormData(event.currentTarget).get("name") ?? "");
      const response = await fetch("/api/tenants", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? "Der Mandant konnte nicht erstellt werden.");
      router.replace("/index.html");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Der Mandant konnte nicht erstellt werden.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="tenant-page">
      <form className="tenant-card" onSubmit={submit}>
        <a className="tenant-brand" href="/">better<span>bmd</span></a>
        <span className="tenant-eyebrow">MANDANT EINRICHTEN</span>
        <h1>Dein Arbeitsbereich</h1>
        <p>Der erste Mandant wird deinem Konto als Administrator zugeordnet. Ein Beispiel-Kontenplan wird als Startbestand angelegt.</p>
        <label htmlFor="tenant-name">Unternehmen oder Organisation</label>
        <input id="tenant-name" name="name" required maxLength={120} autoFocus />
        {error && <p className="tenant-error" role="alert">{error}</p>}
        <button type="submit" disabled={busy}>{busy ? "Wird eingerichtet …" : "Mandant erstellen"}</button>
      </form>
      <style jsx>{`
        .tenant-page { min-height: 100vh; display: grid; place-items: center; padding: 24px; background: #f5f7f6; color: #17211d; font: 16px/1.5 system-ui, sans-serif; }
        .tenant-card { width: min(100%, 480px); display: grid; gap: 16px; padding: 36px; border: 1px solid #e1e8e4; border-radius: 20px; background: white; box-shadow: 0 16px 48px #1f3a2a12; }
        .tenant-brand { color: #183c2b; font-size: 24px; font-weight: 750; text-decoration: none; letter-spacing: -1px; }
        .tenant-brand span { color: #6b8b79; }
        .tenant-eyebrow { color: #60766a; font-size: 11px; font-weight: 700; letter-spacing: .12em; }
        h1, p { margin: 0; } h1 { font-size: 28px; letter-spacing: -.04em; } p { color: #607068; }
        label { color: #34453c; font-size: 13px; font-weight: 650; }
        input { min-width: 0; padding: 12px; border: 1px solid #d5dfd9; border-radius: 9px; color: inherit; font: inherit; }
        button { padding: 12px; border: 0; border-radius: 9px; background: #1d5b3d; color: white; font: inherit; font-weight: 700; cursor: pointer; }
        button:disabled { opacity: .65; cursor: wait; }
        .tenant-error { color: #a22d2d; }
      `}</style>
    </main>
  );
}
