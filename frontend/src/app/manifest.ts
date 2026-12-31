import type { MetadataRoute } from 'next';

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'Word Journaling',
    short_name: 'Journal',
    description:
      'A calm daily journaling app for reflections, mood tracking, writing streaks, and wellbeing analytics.',
    start_url: '/journal',
    display: 'standalone',
    theme_color: '#4f46e5',
    background_color: '#0f172a',
    icons: [
      {
        src: '/icon.svg',
        sizes: 'any',
        type: 'image/svg+xml',
        purpose: 'any',
      },
    ],
  };
}
