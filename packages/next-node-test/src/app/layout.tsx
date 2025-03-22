import React from 'react';
import Child from './child';

export const metadata = {
  title: 'TinyCatch Next.js Test',
  description: 'A test app for TinyCatch Next.js integration',
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body>
        <Child>{children}</Child>
      </body>
    </html>
  );
}
