import { runAction } from "./run-action";
import { PackageOpen } from "lucide-react";
import type { FormEvent, ReactNode } from "react";
import { use, useRef, useState } from "react";

import { AccessGate } from "./access-gate";
import { closeSession, signIn } from "./api";
import { Spinner } from "./chrome";
import { errorMessage } from "./format";
import { OpenPantry } from "./open-pantry";
import { type InitialSession } from "./session";

type AppProps = { restored: Promise<InitialSession> };

type Session = InitialSession | { phase: "loading" };

type LoadingProps = { label: string };

export function LoadingPantry({ label }: LoadingProps): ReactNode {
  return (
    <div className="loading-shell" role="status" aria-live="polite">
      <PackageOpen size={32} strokeWidth={1.7} aria-hidden="true" />
      <Spinner label={label} />
    </div>
  );
}

export function App({ restored }: AppProps): ReactNode {
  const initial = use(restored);
  const active = useRef(initial.phase === "ready");
  const [session, setSession] = useState<Session>(initial);

  async function unlock(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSession({ phase: "loading" });

    try {
      await signIn();
    } catch (cause) {
      setSession({ phase: "locked", error: errorMessage(cause, "Could not sign in.") });
    }
  }

  async function lock(error?: string) {
    if (!active.current) {
      return;
    }

    active.current = false;
    setSession({ phase: "loading" });

    try {
      await closeSession();
      setSession({ phase: "locked", error });
    } catch {
      setSession({
        phase: "locked",
        error: "Sign-out failed. Your session may still be active. Reconnect and reload to retry.",
      });
    }
  }

  if (session.phase === "ready") {
    return (
      <OpenPantry
        initialSnapshot={session.snapshot}
        isCurrent={() => active.current}
        onLock={(error) => runAction(lock(error))}
      />
    );
  }

  if (session.phase === "locked") {
    return (
      <AccessGate error={session.error ?? null} onSubmit={(event) => runAction(unlock(event))} />
    );
  }

  return <LoadingPantry label="Updating session" />;
}
