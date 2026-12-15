import { render } from 'preact';
import { App } from './app.tsx';

/** Renders the widget inside a shadow root, so host page styles cannot reach it. Public API: B-04. */
export function mount(host: HTMLElement): void {
  render(<App />, host.attachShadow({ mode: 'open' }));
}
