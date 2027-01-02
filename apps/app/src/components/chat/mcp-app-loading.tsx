export function McpAppLoading({ height }: { height?: number }) {
  return (
    <div role="status" aria-label="Loading App" className="flex min-h-60 items-center justify-center" style={{ minHeight: height }} data-mcp-app-loading>
      <span className="sr-only">Loading App</span>
      <div className="ow-app-loading-grid grid size-24 gap-1.5" aria-hidden="true">
        {Array.from({ length: 9 }, (_, index) => <span key={index} className="min-h-0 min-w-0 rounded-sm bg-muted" />)}
      </div>
    </div>
  );
}
