'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import Image from 'next/image';
import { apiFetch, isAbortError, saveAuthTokens, warmUpBackend } from '@/lib/api';
import { LoginResponse } from '@/types/auth';
import ThemeToggle from '@/components/theme/ThemeToggle';

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [statusMessage, setStatusMessage] = useState('');
  const [isLoading, setIsLoading] = useState(false);

  const isSubmittingRef = useRef(false);
  const slowTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    void warmUpBackend();
    router.prefetch('/journal');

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

    isSubmittingRef.current = true;
    setIsLoading(true);
    setError('');
    setStatusMessage('');

    const controller = new AbortController();
    abortControllerRef.current = controller;

    if (slowTimerRef.current) {
      clearTimeout(slowTimerRef.current);
    }
    slowTimerRef.current = setTimeout(() => {
      setStatusMessage((prev) => prev || 'Connecting to server, please wait...');
    }, 3_000);

    try {
      const data = await apiFetch<LoginResponse>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
        skipAuth: true,
        retry: true,
        timeoutMs: 20_000,
        maxAttempts: 3,
        signal: controller.signal,
        onRetry: (attempt, maxAttempts) => {
          setStatusMessage(
            `Server is waking up, retrying (${attempt}/${maxAttempts})...`
          );
        },
      });

      if (slowTimerRef.current) {
        clearTimeout(slowTimerRef.current);
        slowTimerRef.current = null;
      }

      // Persist JWT access & refresh tokens
      saveAuthTokens(data.access_token, data.refresh_token);
      setStatusMessage('Signed in! Opening your journal...');

      // Keep loading state active through navigation to prevent flicker or double-submit
      router.push('/journal');
    } catch (err: unknown) {
      if (slowTimerRef.current) {
        clearTimeout(slowTimerRef.current);
        slowTimerRef.current = null;
      }

      if (isAbortError(err) || controller.signal.aborted) {
        return;
      }

      setStatusMessage('');
      setError(err instanceof Error ? err.message : 'Something went wrong. Please try again.');
      isSubmittingRef.current = false;
      setIsLoading(false);
    } finally {
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
      }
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
            Welcome Back
          </h2>
          <p className="text-sm text-center text-slate-500 dark:text-slate-400 mb-6">
            Sign in to capture your daily reflections.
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

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label
                htmlFor="login-email"
                className="block text-sm font-medium text-slate-700 dark:text-slate-300 mb-1"
              >
                Email
              </label>
              <input
                id="login-email"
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

            <div>
              <div className="flex items-center justify-between mb-1">
                <label
                  htmlFor="login-password"
                  className="block text-sm font-medium text-slate-700 dark:text-slate-300"
                >
                  Password
                </label>
                <Link
                  href="/forgot-password"
                  className="text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline"
                >
                  Forgot password?
                </Link>
              </div>
              <input
                id="login-password"
                type="password"
                required
                autoComplete="current-password"
                disabled={isLoading}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full px-4 py-2 border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800/70 focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none transition text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 disabled:bg-slate-50 dark:disabled:bg-slate-800/40"
                placeholder="••••••••"
              />
            </div>

            <button
              type="submit"
              disabled={isLoading}
              className="w-full bg-indigo-600 hover:bg-indigo-700 dark:bg-indigo-500 dark:hover:bg-indigo-400 text-white font-medium py-2.5 rounded-lg transition duration-200 disabled:opacity-50"
            >
              {isLoading ? 'Signing in...' : 'Sign In'}
            </button>
          </form>

          <p className="text-xs text-center text-slate-500 dark:text-slate-400 mt-6">
            Don&apos;t have an account?{' '}
            <Link
              href="/register"
              className="text-indigo-600 dark:text-indigo-400 font-semibold hover:underline"
            >
              Create one
            </Link>
          </p>
        </div>
      </div>
    </div>
  );
}
