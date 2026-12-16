"use client";

import { FormEvent, useState } from "react";
import { useRouter } from "next/navigation";
import { authClient } from "@/lib/auth/client";

export function AuthForm({ mode }: { mode: "sign-in" | "sign-up" }) {
  const router = useRouter();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setNotice("");
    setBusy(true);
    const form = new FormData(event.currentTarget);
    const email = String(form.get("email") ?? "");
    const password = String(form.get("password") ?? "");
    const name = String(form.get("name") ?? "");

    try {
      const result = mode === "sign-in"
        ? await authClient.signIn.email({ email, password })
        : await authClient.signUp.email({ email, password, name });
      if (result.error) throw new Error(result.error.message ?? "Die Anmeldung ist fehlgeschlagen.");
      const response = await fetch("/api/session", { cache: "no-store" });
      if (response.status === 401 && mode === "sign-up") {
        setNotice("Konto erstellt. Bitte bestätige gegebenenfalls deine E-Mail-Adresse und melde dich danach an.");
        return;
      }
      if (!response.ok) throw new Error("Die Sitzung konnte nicht geladen werden.");
      const session = await response.json();
      router.replace(session.tenants.length ? "/index.html" : "/auth/create-tenant");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Die Anmeldung ist fehlgeschlagen.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="auth-page">
      <form className="auth-card" onSubmit={submit}>
        <a className="auth-brand" href="/">better<span>bmd</span></a>
        <span className="auth-eyebrow">ZENTRALER CLOUD-MODUS</span>
        <h1>{mode === "sign-in" ? "Anmelden" : "Konto erstellen"}</h1>
        <p>Neon Managed Better Auth · PostgreSQL</p>
        {mode === "sign-up" && (
          <label>Name<input name="name" autoComplete="name" required maxLength={100} /></label>
        )}
        <label>E-Mail-Adresse<input name="email" type="email" autoComplete="email" required /></label>
        <label>Passwort<input name="password" type="password" autoComplete={mode === "sign-in" ? "current-password" : "new-password"} required minLength={8} /></label>
        {error && <p className="auth-error" role="alert">{error}</p>}
        {notice && <p className="auth-notice" role="status">{notice}</p>}
        <button type="submit" disabled={busy}>{busy ? "Bitte warten …" : mode === "sign-in" ? "Anmelden" : "Konto erstellen"}</button>
        <a href={mode === "sign-in" ? "/auth/sign-up" : "/auth/sign-in"}>
          {mode === "sign-in" ? "Noch kein Konto? Registrieren" : "Bereits registriert? Anmelden"}
        </a>
      </form>
      <style jsx>{`
        .auth-page { min-height: 100vh; display: grid; place-items: center; padding: 24px; background: #f5f7f6; color: #17211d; font: 16px/1.5 system-ui, sans-serif; }
        .auth-card { width: min(100%, 420px); display: grid; gap: 16px; padding: 36px; border: 1px solid #e1e8e4; border-radius: 20px; background: white; box-shadow: 0 16px 48px #1f3a2a12; }
        .auth-brand { color: #183c2b; font-size: 24px; font-weight: 750; text-decoration: none; letter-spacing: -1px; }
        .auth-brand span { color: #6b8b79; }
        .auth-eyebrow { color: #60766a; font-size: 11px; font-weight: 700; letter-spacing: .12em; }
        h1, p { margin: 0; } h1 { font-size: 28px; letter-spacing: -.04em; } p { color: #607068; }
        label { display: grid; gap: 7px; color: #34453c; font-size: 13px; font-weight: 650; }
        input { min-width: 0; padding: 12px; border: 1px solid #d5dfd9; border-radius: 9px; color: inherit; font: inherit; }
        button { padding: 12px; border: 0; border-radius: 9px; background: #1d5b3d; color: white; font: inherit; font-weight: 700; cursor: pointer; }
        button:disabled { opacity: .65; cursor: wait; }
        a:not(.auth-brand) { color: #276344; font-size: 13px; text-align: center; }
        .auth-error { color: #a22d2d; }
        .auth-notice { color: #276344; }
      `}</style>
    </main>
  );
}
