'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import Image from 'next/image';
import { apiFetch, isAbortError, warmUpBackend } from '@/lib/api';
import type { ForgotPasswordResponse } from '@/types/auth';
import ThemeToggle from '@/components/theme/ThemeToggle';

export default function ForgotPasswordPage() {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [error, setError] = useState('');
  const [statusMessage, setStatusMessage] = useState('');
  const [confirmationMessage, setConfirmationMessage] = useState('');
  const [devResetToken, setDevResetToken] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  const isSubmittingRef = useRef(false);
  const slowTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    void warmUpBackend();
    router.prefetch('/reset-password');
    router.prefetch('/login');

    return () => {
      if (slowTimerRef.current) {
        clearTimeout(slowTimerRef.current);
        slowTimerRef.current = null;
      }
      abortControllerRef.current?.abort();
    };
  }, [router]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmittingRef.current) return;

    const trimmedEmail = email.trim();
    if (!trimmedEmail) return;

    isSubmittingRef.current = true;
    setIsLoading(true);
    setError('');
    setStatusMessage('');
    setConfirmationMessage('');
    setDevResetToken(null);

    const controller = new AbortController();
    abortControllerRef.current = controller;

    if (slowTimerRef.current) {
      clearTimeout(slowTimerRef.current);
    }
    slowTimerRef.current = setTimeout(() => {
      setStatusMessage('Connecting to server, please wait...');
    }, 3_000);

    try {
      const data = await apiFetch<ForgotPasswordResponse>(
        '/api/auth/forgot-password',
        {
          method: 'POST',
          body: JSON.stringify({ email: trimmedEmail }),
          skipAuth: true,
          retry: false,
          timeoutMs: 20_000,
          signal: controller.signal,
        }
      );

      if (slowTimerRef.current) {
        clearTimeout(slowTimerRef.current);
        slowTimerRef.current = null;
      }

      setStatusMessage('');
      setConfirmationMessage(
        data?.message ||
          'If an account with that email exists, password reset instructions have been prepared.'
      );
      if (typeof data?.dev_reset_token === 'string' && data.dev_reset_token.trim()) {
        setDevResetToken(data.dev_reset_token.trim());
      }
    } catch (err: unknown) {
      if (slowTimerRef.current) {
        clearTimeout(slowTimerRef.current);
        slowTimerRef.current = null;
      }
      if (isAbortError(err) || controller.signal.aborted) {
        return;
      }
      setStatusMessage('');
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to process your request right now. Please try again.'
      );
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
      isSubmittingRef.current = false;
      setIsLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 dark:bg-slate-950 px-4 py-6 transition-colors">
      <div className="w-full max-w-5xl mx-auto flex justify-end">
        <ThemeToggle />
      </div>

      <div className="flex-1 flex items-center justify-center py-6">
        <div className="max-w-md w-full bg-white dark:bg-slate-900 rounded-xl shadow-lg p-8 border border-slate-100 dark:border-slate-800">
          <div className="flex justify-center mb-3">
            <Image
              src="/icon.svg"
              alt="Word Journaling Logo"
              width={48}
              height={48}
              unoptimized
              className="w-12 h-12 rounded-xl shadow-md"
            />
          </div>
          <h2 className="text-2xl font-bold text-center text-slate-800 dark:text-slate-100 mb-2">
            Forgot Your Password?
          </h2>
          <p className="text-sm text-center text-slate-500 dark:text-slate-400 mb-6">
            Enter your account email and we&apos;ll help you reset your password.
          </p>

          {error && (
            <div className="bg-red-50 dark:bg-red-950/50 text-red-600 dark:text-red-300 text-sm p-3 rounded-lg mb-4 border border-red-100 dark:border-red-900/60">
              {error}
            </div>
          )}

          {isLoading && statusMessage && (
            <div
              role="status"
              aria-live="polite"
              className="bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 text-sm p-3 rounded-lg mb-4 border border-indigo-100 dark:border-indigo-900/60"
            >
              {statusMessage}
            </div>
          )}

          {confirmationMessage && (
            <div
              role="status"
              aria-live="polite"
              className="bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 text-sm p-3.5 rounded-lg mb-4 border border-emerald-200 dark:border-emerald-900/60 space-y-2"
            >
              <p>{confirmationMessage}</p>
              {devResetToken && (
                <div className="pt-2 border-t border-emerald-200/70 dark:border-emerald-800/60 space-y-1.5">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-emerald-800 dark:text-emerald-200">
                    Local Development Reset Link
                  </p>
                  <Link
                    href={`/reset-password?token=${encodeURIComponent(devResetToken)}`}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-700 dark:text-indigo-300 hover:underline"
                  >
                    <span>Continue to Reset Password</span>
                    <span aria-hidden="true">&rarr;</span>
                  </Link>
                </div>
              )}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label
                htmlFor="forgot-email"
                className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1"
              >
                Email
              </label>
              <input
                id="forgot-email"
                type="email"
                required
                autoComplete="email"
                disabled={isLoading}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full px-4 py-2 border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800/70 focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none transition text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 disabled:bg-slate-50 dark:disabled:bg-slate-800/40"
                placeholder="you@example.com"
              />
            </div>

            <button
              type="submit"
              disabled={isLoading}
              className="w-full bg-indigo-600 hover:bg-indigo-700 dark:bg-indigo-500 dark:hover:bg-indigo-400 text-white font-medium py-2.5 rounded-lg transition duration-200 disabled:opacity-50"
            >
              {isLoading ? 'Sending instructions...' : 'Send Reset Instructions'}
            </button>
          </form>

          <div className="mt-6 pt-4 border-t border-slate-100 dark:border-slate-800 flex flex-col items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
            <p>
              Already have a reset token?{' '}
              <Link
                href="/reset-password"
                className="text-indigo-600 dark:text-indigo-400 font-semibold hover:underline"
              >
                Reset password
              </Link>
            </p>
            <Link
              href="/login"
              className="text-slate-600 dark:text-slate-300 hover:text-indigo-600 dark:hover:text-indigo-400 font-medium hover:underline"
            >
              &larr; Back to Sign In
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
