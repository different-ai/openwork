import { guideMetadata, renderGuideArticle } from "../../../components/guide-article";
import { selfHostedChatGPT } from "../../../lib/self-hosted-chatgpt";

export const metadata = guideMetadata(selfHostedChatGPT);

export default async function SelfHostedChatGPTPage() {
  return renderGuideArticle(selfHostedChatGPT);
}
