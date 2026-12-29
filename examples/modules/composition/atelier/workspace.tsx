import { useState } from "react"
import { usePartRef, usePrimitives, type ClientFeatures, type PartProps } from "@openwork/ui/modules"

const checks = [
  ["Audience", "Who needs this, and what should they do next?"],
  ["Evidence", "Which point still needs a source or an example?"],
  ["Handoff", "Is there a clear owner for the next step?"],
]

function Studio({ slots, section, mobile }: PartProps<"app.layout">) {
  const marker = usePartRef()
  const [review, setReview] = useState(false)
  const { Button } = usePrimitives()
  const toggle = review ? "Close brief" : "Review brief"
  return <>
    {slots.navigation}
    <div ref={marker} data-atelier={section} style={{ flex: 1, minWidth: 0, minHeight: 0, display: "flex", flexDirection: "column" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 10, padding: "8px 16px", borderBottom: "1px solid var(--border)" }}>
        <svg width="23" height="23" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path d="M2 20 11 3h3L5 20zm6 0 7.5-14L22 20h-3l-3.5-8L11 20z" fill="currentColor"/>
        </svg>
        <strong style={{ fontSize: 14, fontWeight: 600, letterSpacing: "-0.025em" }}>Atelier</strong>
        <span style={{ fontSize: 13, flex: 1, color: "var(--muted-foreground)" }}>
          {section === "settings" ? "Settings" : mobile ? "" : "Writing desk"}
        </span>
        {section === "workspace" &&
          <Button label={toggle} onClick={() => setReview(open => !open)}>{toggle}</Button>}
      </div>
      <div style={{ flex: 1, display: "flex", flexDirection: mobile ? "column-reverse" : "row", minHeight: 0, minWidth: 0 }}>
        {slots.main}
        {review && section === "workspace" &&
          <aside aria-label="Creative brief" style={{
            flex: mobile ? "0 1 270px" : "0 1 255px", overflow: "auto", padding: mobile ? "12px 18px" : 18,
            borderInlineStart: "1px solid var(--border)", background: "var(--muted)", fontSize: 13,
          }}>
            <h2 style={{ fontSize: 16, fontWeight: 600, letterSpacing: "-0.025em" }}>Creative brief</h2>
            {checks.map(([title, prompt], index) =>
              <div key={title} style={{ marginTop: mobile ? 8 : 18, paddingTop: mobile ? 6 : 14, borderTop: "1px solid var(--border)" }}>
                <strong style={{ fontWeight: 500 }}><span aria-hidden style={{ marginRight: 8, opacity: 0.6 }}>0{index + 1}</span>{title}</strong>
                <p style={{ marginTop: 4, lineHeight: 1.5, color: "color-mix(in srgb, currentColor 77%, transparent)" }}>{prompt}</p>
              </div>
            )}
          </aside>}
      </div>
    </div>
  </>
}

export default {
  desk: {
    title: "Writing desk",
    ui: { app: { layout: { render: Studio } } },
  },
  divider: {
    title: "Navigation divider",
    ui: {
      app: {
        layout: {
          navigation: { render: ({ slots, mobile, navigationOpen }) => <>
            {slots.content}
            {!mobile && navigationOpen && <span aria-hidden data-atelier-divider="" style={{ width: 3, background: "#399475" }} />}
          </> },
        },
      },
    },
  },
  collection: {
    title: "Reference library",
    ui: { sidebar: { navigation: { library: { label: "References" } } } },
  },
} satisfies ClientFeatures
