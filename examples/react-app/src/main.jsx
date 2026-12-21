import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';

function App() {
  const [count, setCount] = useState(0);
  return <main style={{ font: '20px system-ui', textAlign: 'center', marginTop: '20vh' }}>
    <h1>{import.meta.env.VITE_TITLE ?? 'React on Slipway'}</h1>
    <button onClick={() => setCount(count + 1)}>Clicked {count} times</button>
  </main>;
}
createRoot(document.getElementById('root')).render(<App />);
