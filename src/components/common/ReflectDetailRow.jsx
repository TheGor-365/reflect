import React from 'react';
import ReflectContentIcon from './ReflectContentIcon';

// Shared icon-led detail content; parent SmoothDisclosure owns animation.
export default function ReflectDetailRow({ kind, children }) {
  return <div className="reflect-detail-row">
    <ReflectContentIcon kind={kind} size={17}/>
    <div className="reflect-detail-row-content">{children}</div>
  </div>;
}
