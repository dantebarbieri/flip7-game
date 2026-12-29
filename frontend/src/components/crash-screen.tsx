import { Component, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';

/** Something to press when the page breaks. Games and seats survive a reload. */
export default class CrashScreen extends Component<{ children: ReactNode }, { broken: boolean }> {
  override state = { broken: false };

  static getDerivedStateFromError() {
    return { broken: true };
  }

  override render() {
    if (!this.state.broken) return this.props.children;
    return (
      <main role="alert" className="mx-auto max-w-md space-y-4 p-8 text-center">
        <h1 className="font-display text-xl">The page broke</h1>
        <p className="text-muted-foreground">Your game is safe. Reload to carry on where you were.</p>
        <Button onClick={() => window.location.reload()}>Reload</Button>
      </main>
    );
  }
}
