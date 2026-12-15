import { Component, type ErrorInfo, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';

interface State {
  error: Error | null;
}

/**
 * Catches a crash on any screen so the cashier sees a message and a Reload button instead of a
 * blank window. Sales and the open sale are kept on this PC, so reloading loses nothing.
 */
export class ErrorBoundary extends Component<{ children: ReactNode }, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Screen crashed:', error, info.componentStack);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="flex h-screen flex-col items-center justify-center gap-4 p-8 text-center">
        <h1 className="text-2xl font-bold">Something went wrong on this screen</h1>
        <p className="max-w-md text-sm text-muted-foreground">
          Your sales and the sale you were working on are saved on this PC. Reload to carry on. If it keeps
          happening, tell your admin what you were doing.
        </p>
        <pre className="max-w-xl overflow-auto rounded-md bg-muted p-3 text-left text-xs">{this.state.error.message}</pre>
        <div className="flex gap-2">
          <Button onClick={() => window.location.reload()}>Reload</Button>
          <Button variant="outline" onClick={() => this.setState({ error: null })}>
            Try again
          </Button>
        </div>
      </div>
    );
  }
}
