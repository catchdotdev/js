'use client';

import React, { useState } from 'react';
import { init } from '@catch.dev/next';

// init() is for the browser, so it is called from a client component.
init('test-api-key');

function Broken(): React.ReactElement {
  throw new Error('Render failed under a server component');
}

export function Fragile() {
  const [broken, setBroken] = useState(false);
  return broken ? (
    <Broken />
  ) : (
    <button onClick={() => setBroken(true)}>Break this part</button>
  );
}
