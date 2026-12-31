'use client';

import { useEffect, useState } from 'react';
import { ApiError, apiFetch, saveAuthTokens } from '@/lib/api';
import type { ChangePasswordResponse, UserProfile } from '@/types/auth';

export interface AccountSettingsModalProps {
  user: UserProfile;
  onClose: () => void;
  onUserUpdated: (updated: UserProfile) => void;
  onUnauthorized: () => void;
}

const USERNAME_PATTERN = /^[A-Za-z0-9_.-]+$/;

function validateUsername(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length < 3) {
    return 'Username must be at least 3 characters.';
  }
  if (trimmed.length > 50) {
    return 'Username must be 50 characters or fewer.';
  }
  if (!USERNAME_PATTERN.test(trimmed)) {
    return 'Use only letters, numbers, dots, underscores, or hyphens.';
  }
  return null;
}

function formatMemberSince(isoString?: string): string | null {
  if (!isoString) return null;
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString('en-US', {
    month: 'long',
    year: 'numeric',
  });
}

export default function AccountSettingsModal({
  user,
  onClose,
  onUserUpdated,
  onUnauthorized,
}: AccountSettingsModalProps) {
  // Username form state
  const [usernameInput, setUsernameInput] = useState(user.username);
  const [usernameTouched, setUsernameTouched] = useState(false);
  const [isUpdatingUsername, setIsUpdatingUsername] = useState(false);
  const [usernameError, setUsernameError] = useState('');
  const [usernameSuccess, setUsernameSuccess] = useState('');

  // Change password form state
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [isChangingPassword, setIsChangingPassword] = useState(false);
  const [passwordError, setPasswordError] = useState('');
  const [passwordSuccess, setPasswordSuccess] = useState('');

  const isBusy = isUpdatingUsername || isChangingPassword;

  // Close on Escape and lock body scroll while open
  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !isBusy) {
        onClose();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isBusy, onClose]);

  const trimmedUsername = usernameInput.trim();
  const usernameValidationError = validateUsername(usernameInput);
  const usernameUnchanged = trimmedUsername === user.username;
  const memberSince = formatMemberSince(user.created_at);
  const initialLetter = (user.username.trim()[0] ?? '?').toUpperCase();

  const handleUpdateUsername = async (e: React.FormEvent) => {
    e.preventDefault();
    setUsernameTouched(true);
    setUsernameError('');
    setUsernameSuccess('');

    if (usernameValidationError || usernameUnchanged || isUpdatingUsername) {
      return;
    }

    setIsUpdatingUsername(true);
    try {
      const updated = await apiFetch<UserProfile>('/api/auth/me', {
        method: 'PATCH',
        body: JSON.stringify({ username: trimmedUsername }),
      });
      onUserUpdated(updated);
      setUsernameInput(updated.username);
      setUsernameSuccess('Username updated successfully.');
    } catch (err: unknown) {
      if (err instanceof ApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      setUsernameError(
        err instanceof Error
          ? err.message
          : 'Failed to update username. Please try again.'
      );
    } finally {
      setIsUpdatingUsername(false);
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setPasswordError('');
    setPasswordSuccess('');

    if (!currentPassword) {
      setPasswordError('Please enter your current password.');
      return;
    }
    if (newPassword.length < 6) {
      setPasswordError('New password must be at least 6 characters.');
      return;
    }
    if (newPassword.length > 128) {
      setPasswordError('New password must be 128 characters or fewer.');
      return;
    }
    if (newPassword === currentPassword) {
      setPasswordError('New password must be different from your current password.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordError('New passwords do not match.');
      return;
    }

    if (isChangingPassword) return;
    setIsChangingPassword(true);

    try {
      const result = await apiFetch<ChangePasswordResponse>(
        '/api/auth/change-password',
        {
          method: 'POST',
          body: JSON.stringify({
            current_password: currentPassword,
            new_password: newPassword,
          }),
        }
      );
      if (result?.access_token) {
        saveAuthTokens(result.access_token, result.refresh_token);
      }
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setPasswordSuccess(result?.message || 'Password updated successfully.');
    } catch (err: unknown) {
      if (err instanceof ApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      setPasswordError(
        err instanceof Error
          ? err.message
          : 'Failed to update password. Please try again.'
      );
    } finally {
      setIsChangingPassword(false);
    }
  };

  return (
    <div
      className="no-print fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !isBusy) {
          onClose();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="account-settings-title"
        className="w-full max-w-lg max-h-[90vh] overflow-y-auto bg-white dark:bg-slate-900 rounded-2xl shadow-2xl border border-slate-200 dark:border-slate-800"
      >
        {/* Modal Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 dark:border-slate-800 sticky top-0 bg-white dark:bg-slate-900 z-10">
          <h2
            id="account-settings-title"
            className="text-lg font-bold text-slate-900 dark:text-slate-100"
          >
            Account Settings
          </h2>
          <button
            type="button"
            disabled={isBusy}
            onClick={onClose}
            aria-label="Close account settings"
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition disabled:opacity-50"
          >
            <svg
              aria-hidden="true"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="w-4 h-4"
            >
              <path d="M18 6 6 18" />
              <path d="m6 6 12 12" />
            </svg>
          </button>
        </div>

        <div className="p-6 space-y-6">
          {/* Profile Summary */}
          <div className="flex items-center gap-4 p-4 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700/70">
            <div className="w-12 h-12 rounded-full bg-indigo-600 dark:bg-indigo-500 text-white font-bold text-lg flex items-center justify-center shrink-0 shadow-xs">
              {initialLetter}
            </div>
            <div className="min-w-0">
              <p className="text-sm font-bold text-slate-900 dark:text-slate-100 truncate">
                @{user.username}
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
                {user.email}
              </p>
              {memberSince && (
                <p className="text-[11px] text-slate-400 dark:text-slate-500 mt-0.5">
                  Member since {memberSince}
                </p>
              )}
            </div>
          </div>

          {/* Update Username Section */}
          <section className="space-y-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-800 dark:text-slate-100">
                Update Username
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Choose a unique handle between 3 and 50 characters.
              </p>
            </div>

            {usernameError && (
              <div className="bg-red-50 dark:bg-red-950/50 text-red-600 dark:text-red-300 text-xs p-3 rounded-lg border border-red-100 dark:border-red-900/60">
                {usernameError}
              </div>
            )}

            {usernameSuccess && (
              <div
                role="status"
                aria-live="polite"
                className="bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 text-xs p-3 rounded-lg border border-emerald-200 dark:border-emerald-900/60"
              >
                {usernameSuccess}
              </div>
            )}

            <form onSubmit={handleUpdateUsername} className="space-y-3">
              <div>
                <label
                  htmlFor="account-username"
                  className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1"
                >
                  Username
                </label>
                <input
                  id="account-username"
                  type="text"
                  required
                  minLength={3}
                  maxLength={50}
                  disabled={isUpdatingUsername}
                  value={usernameInput}
                  onChange={(e) => {
                    setUsernameInput(e.target.value);
                    setUsernameTouched(true);
                    setUsernameError('');
                    setUsernameSuccess('');
                  }}
                  className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800/70 text-sm text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none transition disabled:bg-slate-50 dark:disabled:bg-slate-800/40"
                  placeholder="yourname"
                />
                {usernameTouched && usernameValidationError ? (
                  <p className="text-xs text-rose-600 dark:text-rose-400 mt-1">
                    {usernameValidationError}
                  </p>
                ) : (
                  <p className="text-[11px] text-slate-400 dark:text-slate-500 mt-1">
                    Letters, numbers, dots (.), underscores (_), and hyphens (-) only.
                  </p>
                )}
              </div>

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={
                    isUpdatingUsername ||
                    Boolean(usernameValidationError) ||
                    usernameUnchanged
                  }
                  className="px-4 py-2 rounded-lg text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 dark:bg-indigo-500 dark:hover:bg-indigo-400 transition disabled:opacity-50"
                >
                  {isUpdatingUsername ? 'Updating...' : 'Save Username'}
                </button>
              </div>
            </form>
          </section>

          <hr className="border-slate-200 dark:border-slate-800" />

          {/* Change Password Section */}
          <section className="space-y-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-800 dark:text-slate-100">
                Change Password
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                Use a strong password of at least 6 characters.
              </p>
            </div>

            {passwordError && (
              <div className="bg-red-50 dark:bg-red-950/50 text-red-600 dark:text-red-300 text-xs p-3 rounded-lg border border-red-100 dark:border-red-900/60">
                {passwordError}
              </div>
            )}

            {passwordSuccess && (
              <div
                role="status"
                aria-live="polite"
                className="bg-emerald-50 dark:bg-emerald-950/50 text-emerald-700 dark:text-emerald-300 text-xs p-3 rounded-lg border border-emerald-200 dark:border-emerald-900/60"
              >
                {passwordSuccess}
              </div>
            )}

            <form onSubmit={handleChangePassword} className="space-y-3">
              <div>
                <label
                  htmlFor="account-current-password"
                  className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1"
                >
                  Current Password
                </label>
                <input
                  id="account-current-password"
                  type="password"
                  required
                  autoComplete="current-password"
                  disabled={isChangingPassword}
                  value={currentPassword}
                  onChange={(e) => {
                    setCurrentPassword(e.target.value);
                    setPasswordError('');
                    setPasswordSuccess('');
                  }}
                  className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800/70 text-sm text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none transition disabled:bg-slate-50 dark:disabled:bg-slate-800/40"
                  placeholder="••••••••"
                />
              </div>

              <div>
                <label
                  htmlFor="account-new-password"
                  className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1"
                >
                  New Password
                </label>
                <input
                  id="account-new-password"
                  type="password"
                  required
                  minLength={6}
                  maxLength={128}
                  autoComplete="new-password"
                  disabled={isChangingPassword}
                  value={newPassword}
                  onChange={(e) => {
                    setNewPassword(e.target.value);
                    setPasswordError('');
                    setPasswordSuccess('');
                  }}
                  className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800/70 text-sm text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none transition disabled:bg-slate-50 dark:disabled:bg-slate-800/40"
                  placeholder="At least 6 characters"
                />
              </div>

              <div>
                <label
                  htmlFor="account-confirm-password"
                  className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1"
                >
                  Confirm New Password
                </label>
                <input
                  id="account-confirm-password"
                  type="password"
                  required
                  minLength={6}
                  maxLength={128}
                  autoComplete="new-password"
                  disabled={isChangingPassword}
                  value={confirmPassword}
                  onChange={(e) => {
                    setConfirmPassword(e.target.value);
                    setPasswordError('');
                    setPasswordSuccess('');
                  }}
                  className="w-full px-3 py-2 border border-slate-300 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800/70 text-sm text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500 outline-none transition disabled:bg-slate-50 dark:disabled:bg-slate-800/40"
                  placeholder="Repeat new password"
                />
                {confirmPassword.length > 0 && newPassword !== confirmPassword && (
                  <p className="text-xs text-rose-600 dark:text-rose-400 mt-1">
                    New passwords do not match.
                  </p>
                )}
              </div>

              <div className="flex justify-end pt-1">
                <button
                  type="submit"
                  disabled={
                    isChangingPassword ||
                    !currentPassword ||
                    newPassword.length < 6 ||
                    confirmPassword !== newPassword
                  }
                  className="px-4 py-2 rounded-lg text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 dark:bg-indigo-500 dark:hover:bg-indigo-400 transition disabled:opacity-50"
                >
                  {isChangingPassword ? 'Updating...' : 'Update Password'}
                </button>
              </div>
            </form>
          </section>
        </div>
      </div>
    </div>
  );
}
