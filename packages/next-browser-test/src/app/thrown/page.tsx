// A server component that fails while a request is answered.
export const dynamic = 'force-dynamic';

export default function ThrownPage() {
  throw new Error('Thrown by a server component');
}
