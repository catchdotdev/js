// A form whose server action fails.
export const dynamic = 'force-dynamic';

async function save() {
  'use server';
  throw new Error('Thrown by a server action');
}

export default function ActionPage() {
  return (
    <form action={save}>
      <button>Save</button>
    </form>
  );
}
