import { DenButton } from "../../app/(den)/_components/ui/button";
import { posthogPersonUrl } from "../../posthog-ui";

export function PosthogPersonLink({ userId }: { userId: string }) {
  const href = posthogPersonUrl(userId);
  if (!href) return null;
  return (
    <DenButton href={href} target="_blank" rel="noreferrer" size="sm" variant="secondary" className="w-fit" data-testid="admin-user-posthog-link">
      View activity in PostHog
    </DenButton>
  );
}
