'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import Image from 'next/image';
import { apiFetch, isAbortError, warmUpBackend } from '@/lib/api';
import type { MessageResponse } from '@/types/auth';
import ThemeToggle from '@/components/theme/ThemeToggle';

export default function ResetPasswordPage() {
  const router = useRouter();
  const [token, setToken] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState('');
  const [statusMessage, setStatusMessage] = useState('');
  const [successMessage, setSuccessMessage] = useState('');
  const [isLoading, setIsLoading] = useState(false);

  const isSubmittingRef = useRef(false);
  const userEditedTokenRef = useRef(false);
  const slowTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  // Warm up backend, prefetch login, and read ?token= safely post-hydration
  useEffect(() => {
    void warmUpBackend();
    router.prefetch('/login');

    let active = true;
    void Promise.resolve().then(() => {
      if (!active || userEditedTokenRef.current) return;
      try {
        const params = new URLSearchParams(window.location.search);
        const queryToken = params.get('token')?.trim();
        if (queryToken) {
          setToken(queryToken);
        }
      } catch {
        // Ignore malformed URL query
      }
    });

    return () => {
      active = false;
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

    setError('');
    setSuccessMessage('');

    const trimmedToken = token.trim();
    if (!trimmedToken) {
      setError('Please enter your password reset token.');
      return;
    }
    if (newPassword.length < 6) {
      setError('New password must be at least 6 characters.');
      return;
    }
    if (newPassword.length > 128) {
      setError('New password must be 128 characters or fewer.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('New passwords do not match.');
      return;
    }

    isSubmittingRef.current = true;
    setIsLoading(true);
    setStatusMessage('');

    const controller = new AbortController();
    abortControllerRef.current = controller;

    if (slowTimerRef.current) {
      clearTimeout(slowTimerRef.current);
    }
    slowTimerRef.current = setTimeout(() => {
      setStatusMessage('Connecting to server, please wait...');
    }, 3_000);

    try {
      const result = await apiFetch<MessageResponse>('/api/auth/reset-password', {
        method: 'POST',
        body: JSON.stringify({
          token: trimmedToken,
          new_password: newPassword,
        }),
        skipAuth: true,
        retry: false,
        timeoutMs: 20_000,
        signal: controller.signal,
      });

      if (slowTimerRef.current) {
        clearTimeout(slowTimerRef.current);
        slowTimerRef.current = null;
      }

      setStatusMessage('');
      setNewPassword('');
      setConfirmPassword('');
      setSuccessMessage(
        result?.message ||
          'Password has been reset successfully. You can now sign in.'
      );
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
          : 'Failed to reset password. Please check your token and try again.'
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
            Reset Your Password
          </h2>
          <p className="text-sm text-center text-slate-500 dark:text-slate-400 mb-6">
            Enter your reset token and choose a new password.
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

          {successMessage ? (
            <div className="space-y-4">
              <div
                role="status"
                aria-live="polite"
                className="bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 text-sm p-4 rounded-lg border border-emerald-200 dark:border-emerald-900/60"
              >
                {successMessage}
              </div>
              <Link
                href="/login"
                className="block w-full text-center bg-indigo-600 hover:bg-indigo-700 dark:bg-indigo-500 dark:hover:bg-indigo-400 text-white font-medium py-2.5 rounded-lg transition"
              >
                Sign In Now
              </Link>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-4">
              <div>
                <label
                  htmlFor="reset-token"
                  className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  Reset Token
                </label>
                <input
                  id="reset-token"
                  type="text"
                  required
                  disabled={isLoading}
                  value={token}
                  onChange={(e) => {
                    userEditedTokenRef.current = true;
                    setToken(e.target.value);
                  }}
                  className="w-full px-4 py-2 border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800/70 focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none transition text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 font-mono text-xs disabled:bg-slate-50 dark:disabled:bg-slate-800/40"
                  placeholder="Paste your password reset token"
                />
              </div>

              <div>
                <label
                  htmlFor="reset-new-password"
                  className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  New Password
                </label>
                <input
                  id="reset-new-password"
                  type="password"
                  required
                  minLength={6}
                  maxLength={128}
                  autoComplete="new-password"
                  disabled={isLoading}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  className="w-full px-4 py-2 border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800/70 focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none transition text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 disabled:bg-slate-50 dark:disabled:bg-slate-800/40"
                  placeholder="At least 6 characters"
                />
              </div>

              <div>
                <label
                  htmlFor="reset-confirm-password"
                  className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1"
                >
                  Confirm New Password
                </label>
                <input
                  id="reset-confirm-password"
                  type="password"
                  required
                  minLength={6}
                  maxLength={128}
                  autoComplete="new-password"
                  disabled={isLoading}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  className="w-full px-4 py-2 border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800/70 focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none transition text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 disabled:bg-slate-50 dark:disabled:bg-slate-800/40"
                  placeholder="Repeat your new password"
                />
                {confirmPassword.length > 0 && newPassword !== confirmPassword && (
                  <p className="text-xs text-rose-600 dark:text-rose-400 mt-1">
                    New passwords do not match.
                  </p>
                )}
              </div>

              <button
                type="submit"
                disabled={isLoading}
                className="w-full bg-indigo-600 hover:bg-indigo-700 dark:bg-indigo-500 dark:hover:bg-indigo-400 text-white font-medium py-2.5 rounded-lg transition duration-200 disabled:opacity-50"
              >
                {isLoading ? 'Resetting password...' : 'Reset Password'}
              </button>
            </form>
          )}

          <p className="text-xs text-center text-slate-500 dark:text-slate-400 mt-6">
            <Link
              href="/login"
              className="text-indigo-600 dark:text-indigo-400 font-semibold hover:underline"
            >
              &larr; Back to Sign In
            </Link>
          </p>
        </div>
      </div>
    </div>
  );
}
