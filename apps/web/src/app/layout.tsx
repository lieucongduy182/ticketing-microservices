import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { Header } from '../components/header';
import './globals.css';

export const metadata: Metadata = { title: 'Ticketing', description: 'Seated event tickets' };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <Header />
        <main>{children}</main>
      </body>
    </html>
  );
}
