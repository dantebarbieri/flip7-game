import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';

interface Props {
  title: string;
  children?: ReactNode;
  action?: ReactNode;
  /** The way out, if not to the online tables. */
  exit?: ReactNode;
}

/** A page that says why there is no table on it. */
export default function Notice({ title, children, action, exit = <Link to="/online">Online tables</Link> }: Props) {
  return (
    <main className="mx-auto max-w-md space-y-4 p-8 text-center">
      <h1 className="font-display text-xl">{title}</h1>
      {children && <p className="text-muted-foreground">{children}</p>}
      <div className="flex flex-wrap justify-center gap-2">
        {action}
        <Button asChild variant={action ? 'secondary' : 'default'}>
          {exit}
        </Button>
      </div>
    </main>
  );
}
