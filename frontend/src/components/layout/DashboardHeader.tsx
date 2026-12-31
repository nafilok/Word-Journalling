'use client';

import { useState } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import type { UserProfile } from '@/types/auth';
import ThemeToggle from '@/components/theme/ThemeToggle';

export interface DashboardHeaderProps {
  activeTab: 'journal' | 'analytics';
  user: UserProfile | null;
  onOpenAccountSettings: () => void;
  onSignOut: () => void | Promise<void>;
}

export default function DashboardHeader({
  activeTab,
  user,
  onOpenAccountSettings,
  onSignOut,
}: DashboardHeaderProps) {
  const [isSigningOut, setIsSigningOut] = useState(false);
  const userInitial = user ? (user.username.trim()[0] ?? '?').toUpperCase() : '';

  const handleSignOutClick = async () => {
    if (isSigningOut) return;
    setIsSigningOut(true);
    try {
      await onSignOut();
    } finally {
      setIsSigningOut(false);
    }
  };

  return (
    <header className="no-print bg-white dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800 sticky top-0 z-20 transition-colors">
      <div className="max-w-6xl mx-auto px-4 py-3 flex flex-wrap justify-between items-center gap-3">
        {/* Brand & Primary Navigation Tabs */}
        <div className="flex items-center gap-4 sm:gap-6">
          <Link href="/journal" className="flex items-center gap-2.5 group">
            <Image
              src="/icon.svg"
              alt="Word Journaling Icon"
              width={32}
              height={32}
              unoptimized
              className="w-8 h-8 rounded-lg shadow-sm"
            />
            <span className="text-lg sm:text-xl font-bold text-slate-800 dark:text-slate-100 group-hover:text-indigo-600 dark:group-hover:text-indigo-400 transition">
              Word Journaling
            </span>
          </Link>

          <nav aria-label="Main navigation" className="flex items-center gap-1">
            <Link
              href="/journal"
              aria-current={activeTab === 'journal' ? 'page' : undefined}
              className={`px-3 py-1.5 rounded-lg text-xs sm:text-sm font-semibold transition ${
                activeTab === 'journal'
                  ? 'bg-indigo-50 dark:bg-indigo-950/70 text-indigo-700 dark:text-indigo-300'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              Journal
            </Link>
            <Link
              href="/analytics"
              aria-current={activeTab === 'analytics' ? 'page' : undefined}
              className={`px-3 py-1.5 rounded-lg text-xs sm:text-sm font-semibold transition ${
                activeTab === 'analytics'
                  ? 'bg-indigo-50 dark:bg-indigo-950/70 text-indigo-700 dark:text-indigo-300'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-900 dark:hover:text-slate-100'
              }`}
            >
              Analytics
            </Link>
          </nav>
        </div>

        {/* Theme Switcher, Profile Pill & Sign Out */}
        <div className="flex items-center gap-2 sm:gap-3 ml-auto">
          <ThemeToggle />

          {user && (
            <button
              type="button"
              onClick={onOpenAccountSettings}
              title="Account settings"
              aria-label={`Account settings for @${user.username}`}
              className="inline-flex items-center gap-2 pl-1.5 pr-3 py-1 rounded-full border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/80 hover:bg-indigo-50 dark:hover:bg-indigo-950/60 hover:border-indigo-200 dark:hover:border-indigo-700 transition"
            >
              <span className="w-6 h-6 rounded-full bg-indigo-600 dark:bg-indigo-500 text-white text-xs font-bold flex items-center justify-center shrink-0">
                {userInitial}
              </span>
              <span className="text-xs font-semibold text-slate-700 dark:text-slate-200 max-w-[110px] truncate">
                @{user.username}
              </span>
            </button>
          )}

          <button
            type="button"
            disabled={isSigningOut}
            onClick={() => void handleSignOutClick()}
            className="text-xs sm:text-sm font-medium text-slate-600 dark:text-slate-300 hover:text-red-600 dark:hover:text-rose-400 transition px-1.5 py-1 disabled:opacity-50"
          >
            {isSigningOut ? 'Signing out...' : 'Sign Out'}
          </button>
        </div>
      </div>
    </header>
  );
}
