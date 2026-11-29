import { useAuthActions } from "@convex-dev/auth/react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { LocalePicker } from "./i18n/LocalePicker";

const inputClass =
  "w-full rounded-lg border border-gray-300 px-4 py-3 text-sm text-gray-900 placeholder-gray-400 outline-none transition-colors focus:border-gray-900 focus:ring-1 focus:ring-gray-900";

export function SignIn() {
  const { signIn } = useAuthActions();
  const { t } = useTranslation();
  const [step, setStep] = useState<"signUp" | "signIn">("signIn");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-4 bg-gray-50 px-4">
      <form
        className="w-full max-w-sm rounded-xl border border-gray-200 bg-white p-8 shadow-sm"
        onSubmit={(event) => {
          event.preventDefault();
          setError(null);
          setBusy(true);
          const formData = new FormData(event.currentTarget);
          signIn("password", formData)
            // Production redacts server errors, so the cause can't be told apart here.
            .catch((e) => {
              console.error(e);
              setError(step === "signIn" ? t("auth.signInFailed") : t("auth.signUpFailed"));
            })
            .finally(() => setBusy(false));
        }}
      >
        <h1 className="mb-6 text-center text-2xl font-bold text-gray-900">
          {t("app.title")}
        </h1>
        {step === "signUp" && (
          <p className="-mt-3 mb-6 text-center text-sm text-gray-500">{t("auth.wishlistIntro")}</p>
        )}
        <button
          type="button"
          disabled={busy}
          className="flex w-full items-center justify-center gap-2 rounded-lg border border-gray-300 bg-white px-4 py-3 text-sm font-medium text-gray-900 transition-colors hover:bg-gray-50 disabled:opacity-50"
          onClick={() => {
            setError(null);
            setBusy(true);
            // Leaves for Google and comes back signed in.
            signIn("google").catch((e) => {
              console.error(e);
              setError(t("auth.signInFailed"));
              setBusy(false);
            });
          }}
        >
          <GoogleLogo />
          {t("auth.google")}
        </button>
        <div className="my-4 flex items-center gap-3 text-xs text-gray-400" aria-hidden="true">
          <span className="h-px flex-1 bg-gray-200" />
          {t("auth.or")}
          <span className="h-px flex-1 bg-gray-200" />
        </div>
        <div className="space-y-4">
          <input
            name="email"
            placeholder={t("auth.email")}
            type="email"
            autoComplete="email"
            required
            className={inputClass}
          />
          <input
            name="password"
            placeholder={t("auth.password")}
            type="password"
            autoComplete={step === "signIn" ? "current-password" : "new-password"}
            minLength={step === "signUp" ? 8 : undefined}
            title={step === "signUp" ? t("auth.passwordHint") : undefined}
            required
            className={inputClass}
          />
          <input name="flow" type="hidden" value={step} />
          {error && <p className="text-sm text-red-600">{error}</p>}
          <button
            type="submit"
            disabled={busy}
            className="w-full rounded-lg bg-gray-900 px-4 py-3 text-sm font-medium text-white transition-colors hover:bg-gray-800 disabled:opacity-50"
          >
            {step === "signIn" ? t("auth.signIn") : t("auth.signUp")}
          </button>
        </div>
        <div className="mt-6 text-center">
          <button
            type="button"
            className="text-sm text-gray-500 underline decoration-gray-300 underline-offset-4 transition-colors hover:text-gray-900 hover:decoration-gray-900"
            onClick={() => {
              setError(null);
              setStep(step === "signIn" ? "signUp" : "signIn");
            }}
          >
            {step === "signIn" ? t("auth.signUpInstead") : t("auth.signInInstead")}
          </button>
        </div>
      </form>
      <LocalePicker />
    </div>
  );
}

function GoogleLogo() {
  return (
    <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
      <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
      <path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
      <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
      <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
    </svg>
  );
}
