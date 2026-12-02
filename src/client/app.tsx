import { PackageOpen } from "lucide-react";
import type { FormEvent, ReactNode } from "react";
import { use, useRef, useState } from "react";

import { AccessGate } from "./access-gate";
import { closeSession } from "./api";
import { Spinner } from "./chrome";
import { errorMessage } from "./format";
import { OpenPantry } from "./open-pantry";
import { rememberTab, unlockPantry, type InitialSession } from "./session";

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
  const currentTab = useRef(initial.phase === "ready" ? initial.tabId : null);
  const [session, setSession] = useState<Session>(initial);
  const [tokenInput, setTokenInput] = useState("");

  async function unlock(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const candidate = tokenInput.trim();

    if (!candidate) {
      setSession({ phase: "locked", error: "Enter the admin token to continue." });

      return;
    }

    setSession({ phase: "loading" });

    try {
      const opened = await unlockPantry(candidate);
      currentTab.current = opened.tabId;
      setTokenInput("");
      setSession(opened);
    } catch (cause) {
      setSession({
        phase: "locked",
        error: errorMessage(cause, "That token did not unlock this pantry."),
      });
    }
  }

  function lock(tabId: string, error?: string): void {
    if (currentTab.current !== tabId) {
      return;
    }

    currentTab.current = null;
    rememberTab(null);
    setSession({ phase: "locked", error });
    // Forgetting the tab ID also locks locally when the station is unreachable.
    void closeSession(tabId).catch(() => {});
  }

  if (session.phase === "ready") {
    return (
      <OpenPantry
        key={session.tabId}
        initialSnapshot={session.snapshot}
        credential={session.credential}
        isCurrent={() => currentTab.current === session.tabId}
        onLock={(error) => lock(session.tabId, error)}
      />
    );
  }

  if (session.phase === "locked") {
    return (
      <AccessGate
        token={tokenInput}
        error={session.error ?? null}
        loading={false}
        onTokenChange={setTokenInput}
        onSubmit={(event) => void unlock(event)}
      />
    );
  }

  return <LoadingPantry label="Opening pantry" />;
}
