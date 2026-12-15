'use client';
import { createContext, useContext, useRef, type ReactNode } from 'react';
import { ArrowLeft } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { useHasUnsaved, useRequestDiscard } from '@/lib/unsaved-changes.tsx';
import type { ActiveContext } from './context-switch';
import type { RegisterSetup } from './school-year-picker';

export const TaskContext = createContext<null | { context: ActiveContext; epoch: number; setup: RegisterSetup | null;
  today: string; scopeKey: string; onSessionLost: () => void }>(null);

export function useTaskContext() { return useContext(TaskContext); }

/** Behåll ursprungsvyn monterad. En väntande skrivning måste få ett svar även vid Esc. */
export function TaskDialog({ title, backLabel, children, onClose, dirtyPrefix, ownBack = false }: {
  title: string; backLabel: string; children: ReactNode; onClose: () => void; dirtyPrefix?: string; ownBack?: boolean;
}) {
  const blocked = useHasUnsaved('navigation-block:'), dirty = useHasUnsaved(dirtyPrefix ?? 'task-dialog:');
  const confirm = useRequestDiscard(), pending = useRef(false);
  async function close() {
    if (blocked || pending.current) return;
    pending.current = true;
    try { if (!dirty || await confirm()) onClose(); } finally { pending.current = false; }
  }
  return <Dialog open onOpenChange={open => { if (!open) void close(); }}>
    <DialogContent showCloseButton={false} className="max-h-[92dvh] overflow-y-auto sm:max-w-6xl">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <DialogTitle>{title}</DialogTitle>
        {!ownBack && <Button type="button" variant="outline" disabled={blocked} onClick={() => void close()}><ArrowLeft aria-hidden/>{backLabel}</Button>}
      </div>
      <DialogDescription className="sr-only">Du kan gå tillbaka till samma plats när du är klar.</DialogDescription>
      <div className="min-w-0">{children}</div>
    </DialogContent>
  </Dialog>;
}

export function TaskRow({ title, detail, action, children }: { title: string; detail: ReactNode; action?: ReactNode; children?: ReactNode }) {
  return <div className="grid min-w-0 gap-2 py-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-start">
    <div className="min-w-0 space-y-1"><h4 className="font-semibold">{title}</h4>
      <div className="text-sm text-muted-foreground">{detail}</div>{children}</div>
    {action && <div className="flex flex-wrap items-center gap-2">{action}</div>}
  </div>;
}
