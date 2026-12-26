"use client";
import type { ReactNode } from "react";

/** A submit button that asks first, for actions that are awkward to undo. */
export default function ConfirmButton({ ask, className, children }: { ask: string; className?: string; children: ReactNode }) {
  return (
    <button className={className} onClick={(e) => { if (!window.confirm(ask)) e.preventDefault(); }}>
      {children}
    </button>
  );
}
