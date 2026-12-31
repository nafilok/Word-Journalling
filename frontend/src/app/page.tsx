import { redirect } from 'next/navigation';

export default function RootPage() {
  // Server-side redirect to the login page
  redirect('/login');
}
