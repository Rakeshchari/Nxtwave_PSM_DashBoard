import './globals.css';
import type { ReactNode } from 'react';

export const metadata = { title: 'PSM Dashboard', description: 'Candidate ownership & placement tracking' };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        {/* apply a saved light/dark choice before first paint (no flash) */}
        <script dangerouslySetInnerHTML={{ __html: "try{var t=localStorage.getItem('psm-theme');if(t)document.documentElement.dataset.theme=t}catch(e){}" }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
