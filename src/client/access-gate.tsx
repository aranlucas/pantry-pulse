import { AlertCircle, LockKeyhole } from "lucide-react";
import type { FormEvent, ReactNode } from "react";

import { BrandMark } from "./chrome";

type AccessGateProps = {
  error: string | null;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
};

export function AccessGate({ error, onSubmit }: AccessGateProps): ReactNode {
  return (
    <div className="access-shell">
      <header className="app-header access-header">
        <BrandMark />
      </header>

      <main className="access-layout" id="main-content">
        <section className="access-copy" aria-labelledby="access-title">
          <p className="eyebrow">Private pantry station</p>
          <h1 id="access-title">Open your pantry</h1>
          <p className="access-intro">
            Sign in with your shared account to see what is in stock, what needs a restock, and the
            latest scan from the pantry station.
          </p>
          <form className="access-form" onSubmit={onSubmit}>
            <button className="primary-button access-submit" type="submit">
              Sign in
            </button>
            <p className="session-note">
              <LockKeyhole size={15} strokeWidth={1.8} aria-hidden="true" />
              Only authorized accounts can open this pantry.
            </p>
            {error ? (
              <p className="form-error" role="alert">
                <AlertCircle size={17} strokeWidth={1.9} aria-hidden="true" />
                {error}
              </p>
            ) : null}
          </form>
        </section>
        <div className="access-rail" aria-hidden="true" />
      </main>
    </div>
  );
}
