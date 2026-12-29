import { Button } from "@base-ui/react/button";
import { Component, lazy, Suspense, useCallback, useId, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { extractOfficeText, reviewPresentation } from "@openwork/workbook";
import { ChevronDown } from "lucide-react";
import "./office-visual-preview.css";
import { uiText } from "./ui-text";

const OfficeViewer = lazy(() => import("./office-visual-preview-engine"));

type PreviewProps = {
  bytes: ArrayBuffer;
  filename: string;
  fallback: ReactNode;
};

export function OfficeVisualPreview(props: PreviewProps) {
  const { bytes, filename } = props;
  const [source, setSource] = useState({ bytes, filename, revision: 0 });
  if (source.bytes !== bytes || source.filename !== filename) {
    setSource({ bytes, filename, revision: source.revision + 1 });
  }
  return <PreviewSession key={source.revision} {...props} />;
}

class ViewerBoundary extends Component<{ children: ReactNode; onFailure: () => void }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch() {
    this.props.onFailure();
  }

  render() {
    return this.state.failed ? null : this.props.children;
  }
}

function OfficeText({ bytes, filename, fallback }: PreviewProps) {
  const id = useId();
  const kind = /\.docx$/i.test(filename) ? "docx" : "pptx";
  const { data, isPending } = useQuery({
    queryKey: ["office-text", id],
    queryFn: () => extractOfficeText(kind, new Uint8Array(bytes), { format: "outline" }),
    networkMode: "always", staleTime: Infinity, gcTime: 0, retry: false,
  });
  if (isPending) return <div role="status">{uiText("Reading text…")}</div>;
  if (!data) return fallback;
  return <div className="oa-office-text">
    {data.truncated && <p role="status">{uiText("Showing part of the text.")}</p>}
    {data.kind === "docx" ? data.paragraphs.map(({ text, heading }, index) =>
      heading ? <h3 key={index}>{text}</h3> : <p key={index}>{text}</p>,
    ) : data.slides.map(({ title, bullets }, index) => (
      <section key={index}>
        <h3>{uiText("Slide {number}", { number: index + 1 })}{title && ` · ${title}`}</h3>
        {!title && !bullets.length && <p>{uiText("No slide text.")}</p>}
        {bullets.map((text, line) => <p key={line}>{text}</p>)}
      </section>
    ))}
  </div>;
}

function SlideChecks({ bytes }: { bytes: ArrayBuffer }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const { data, isError } = useQuery({
    queryKey: ["slide-checks", id],
    queryFn: () => reviewPresentation(new Uint8Array(bytes)),
    enabled: open, networkMode: "always", staleTime: Infinity, gcTime: 0, retry: false,
  });
  return <div className="oa-slide-checks" onKeyDown={event => {
    if (event.key === "Escape" && open) {
      event.stopPropagation();
      setOpen(false);
      event.currentTarget.querySelector("button")?.focus();
    }
  }} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}>
    <Button aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen(!open)}>{uiText("Layout checks")} <ChevronDown /></Button>
    {open && <div id={id} role="region" aria-label={uiText("Layout checks")} tabIndex={0} className="oa-slide-results">
      <strong role="status">{isError ? uiText("Couldn’t check this presentation") : !data ? uiText("Checking slides…") : uiText(data.slideCount === 1 ? "{count} slide checked" : "{count} slides checked", { count: data.slideCount })}</strong>
      {data && (data.issues.length ? <ol>{data.issues.slice(0, 30).map((issue, index) => <li key={index}><b>{uiText("Slide {number}", { number: issue.slide })}</b> · {issue.message}</li>)}</ol> : <p>{uiText("No layout issues detected.")}</p>)}
      {data && data.issues.length > 30 && <p>{uiText("Showing 30 of {count} findings.", { count: data.issues.length })}</p>}
      <p>{uiText("Automated checks can miss visual details. Review the slides before sharing.")}</p>
    </div>}
  </div>;
}

function PreviewSession({ bytes, filename, fallback }: PreviewProps) {
  const [mode, setMode] = useState<"visual" | "alternate" | "failed">("visual");
  const spreadsheet = /\.xlsx$/i.test(filename);
  const fail = useCallback(() => setMode("failed"), []);
  return (
    <section className="oa-office" aria-label={filename}>
      {mode === "visual" ? (
        <ViewerBoundary onFailure={fail}>
          <Suspense fallback={<div className="oa-office-placeholder" role="status" aria-label={uiText("Opening preview")} />}>
            <OfficeViewer bytes={bytes} filename={filename} onFailure={fail}>
              {/\.(pptx|potx)$/i.test(filename) && <SlideChecks bytes={bytes} />}
              <Button onClick={() => setMode("alternate")}>{spreadsheet ? uiText("Open spreadsheet") : uiText("Show text")}</Button>
            </OfficeViewer>
          </Suspense>
        </ViewerBoundary>
      ) : (
        <>
          <div className="oa-office-bar">
            {mode === "failed" && <span role="status">{uiText("Visual preview unavailable")}</span>}
            <Button onClick={() => setMode("visual")}>{mode === "failed" ? uiText("Retry preview") : uiText("Show preview")}</Button>
          </div>
          <div className="oa-office-alternate">{spreadsheet ? fallback : <OfficeText bytes={bytes} filename={filename} fallback={fallback} />}</div>
        </>
      )}
    </section>
  );
}
