import './globals.css';
import type { Metadata, Viewport } from 'next';
import { Inter } from 'next/font/google';
import { THEME_INIT_SCRIPT } from '@/lib/theme';
import { ThemeProvider } from '@/components/theme/ThemeProvider';
import PwaSupport from '@/components/pwa/PwaSupport';

const inter = Inter({ subsets: ['latin'] });

export const metadata: Metadata = {
  title: 'Word Journaling',
  description:
    'A calm daily journaling app for reflections, mood tracking, writing streaks, and wellbeing analytics.',
  appleWebApp: {
    capable: true,
    statusBarStyle: 'default',
    title: 'Word Journaling',
  },
  icons: {
    icon: [
      { url: '/icon.svg', type: 'image/svg+xml' },
    ],
    shortcut: '/icon.svg',
    apple: '/icon.svg',
  },
};

export const viewport: Viewport = {
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#f8fafc' },
    { media: '(prefers-color-scheme: dark)', color: '#020617' },
  ],
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body
        className={`${inter.className} bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100 antialiased transition-colors`}
      >
        <ThemeProvider>
          <PwaSupport />
          {children}
        </ThemeProvider>
      </body>
    </html>
  );
}
