import * as React from 'react';
/** Production / ENABLE_CROSSHAIRS=false entry: identical API, zero instrumentation. */
export function registerReactAdapter(): void {}
export function MfeProfilerBoundary({ children }: { mfe: string; children?: React.ReactNode; fallback?: React.ReactNode }) {
  return React.createElement(React.Fragment, null, children);
}
export class CrosshairsBoundary extends React.Component<{ mfe: string; children?: React.ReactNode; fallback?: React.ReactNode }> {
  render() { return React.createElement(React.Fragment, null, this.props.children); }
}
