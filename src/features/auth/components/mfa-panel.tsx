"use client";

import Image from "next/image";
import { useState, useTransition } from "react";
import { ActionForm } from "@/components/ui/action-form";
import { Button } from "@/components/ui/button";
import { CodeField } from "@/components/ui/code-field";
import { Notice } from "@/components/ui/surface";
import { TextField } from "@/components/ui/field";
import { CopyBox } from "@/components/ui/copy-box";
import { createRecoveryCodes, redeemRecoveryCode, startEnrolment, verifyCode } from "../actions";

export function CodeForm({ factorId, next }: { factorId: string; next?: string }) {
  return (
    <ActionForm action={verifyCode} submit="Verify" fullWidth>
      {(state) => (
        <>
          <input type="hidden" name="factorId" value={factorId} />
          <input type="hidden" name="next" value={next ?? ""} />
          <CodeField
            label="6-digit code"
            name="code"
            errors={state.fieldErrors?.code}
            rejection={!state.ok && (state.message || state.fieldErrors) ? state : undefined}
          />
        </>
      )}
    </ActionForm>
  );
}

export function EnrolPanel({ next }: { next?: string }) {
  const [pending, start] = useTransition();
  const [setup, setSetup] = useState<{ factorId: string; qr: string; secret: string }>();
  const [error, setError] = useState<string>();

  if (!setup)
    return (
      <div className="space-y-4">
        {error && <Notice tone="alert">{error}</Notice>}
        <p className="text-muted text-sm">
          Use an authenticator app such as Google Authenticator or 1Password.
        </p>
        <Button
          className="w-full"
          loading={pending}
          onClick={() =>
            start(async () => {
              const result = await startEnrolment();
              if ("error" in result) setError(result.error);
              else setSetup(result);
            })
          }
        >
          Set up two-step verification
        </Button>
      </div>
    );

  return (
    <div className="space-y-5">
      <Image
        src={setup.qr}
        alt="QR code for your authenticator app"
        width={176}
        height={176}
        unoptimized
        className="rounded-control border-line mx-auto block border bg-white p-2"
      />
      <p className="text-muted text-center text-xs">
        Can&apos;t scan it? Enter this key:{" "}
        <code className="text-ink font-mono break-all">{setup.secret}</code>
      </p>
      <CodeForm factorId={setup.factorId} next={next} />
    </div>
  );
}

/** For someone without their phone: a one-time recovery code instead of the 6-digit code. */
export function RecoveryForm({ next }: { next?: string }) {
  const [open, setOpen] = useState(false);
  if (!open)
    return (
      <button
        type="button"
        className="text-muted text-sm font-medium underline-offset-4 hover:underline"
        onClick={() => setOpen(true)}
      >
        Lost your phone? Use a recovery code
      </button>
    );
  return (
    <ActionForm action={redeemRecoveryCode} submit="Use recovery code" variant="outline" fullWidth>
      {(state) => (
        <>
          <input type="hidden" name="next" value={next ?? ""} />
          <TextField
            label="Recovery code"
            name="code"
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            autoFocus
            placeholder="ABCDE-23456"
            hint="Each code works once. You'll then set up your authenticator app again."
            errors={state.fieldErrors?.code}
          />
        </>
      )}
    </ActionForm>
  );
}

/** Creates a fresh set of recovery codes and shows them once. */
export function RecoveryCodes({ left }: { left: number }) {
  const [pending, start] = useTransition();
  const [codes, setCodes] = useState<string[]>();
  const [error, setError] = useState<string>();
  const create = () =>
    start(async () => {
      const result = await createRecoveryCodes();
      if ("error" in result) setError(result.error);
      else {
        setCodes(result.codes);
        setError(undefined);
      }
    });

  if (codes) {
    const text = codes.join("\n");
    return (
      <div className="space-y-4">
        <Notice tone="alert">
          Save these now, somewhere safe and away from your phone. They won&apos;t be shown again,
          and your old codes no longer work.
        </Notice>
        <ol className="grid grid-cols-2 gap-2 font-mono text-sm" aria-label="Recovery codes">
          {codes.map((c) => (
            <li
              key={c}
              className="rounded-control border-line border bg-white/60 px-3 py-2 text-center"
            >
              {c}
            </li>
          ))}
        </ol>
        <CopyBox
          label="All codes"
          text={text}
          hint="Each code signs you in once if you lose your authenticator app."
        />
        <a
          className="text-brand text-sm font-medium"
          href={`data:text/plain;charset=utf-8,${encodeURIComponent(`space17 RMS recovery codes\n\n${text}\n`)}`}
          download="space17-recovery-codes.txt"
        >
          Download as a text file
        </a>
      </div>
    );
  }
  return (
    <div className="space-y-4">
      {error && <Notice tone="alert">{error}</Notice>}
      {left === 0 ? (
        <Notice tone="alert">
          You have no recovery codes. Without them, losing your phone locks you out.
        </Notice>
      ) : (
        <p className="text-muted text-sm">
          {left} of 10 unused. Each one signs you in once if you lose your authenticator app.
        </p>
      )}
      <Button variant={left === 0 ? "brand" : "outline"} loading={pending} onClick={create}>
        {left === 0 ? "Create recovery codes" : "Create new codes"}
      </Button>
    </div>
  );
}
