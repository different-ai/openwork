import { createContext, useContext } from "react";
import type { DenOrgUsableGatewayProvider } from "@/app/lib/den";
import type { ModelOption, ModelRef } from "@/app/types";
import type { ChatStart } from "./chat-defaults";

export type PersonalOption = Pick<ModelOption, "providerID" | "modelID" | "providerInstanceId" | "title" | "disabled" | "problem" | "gatewayAuthorization">;
export type ModelSettings = {
  providers?: readonly DenOrgUsableGatewayProvider[] | null;
  start?: ChatStart;
  personal?: ModelRef | null;
  locked: boolean;
  pending: boolean;
  localOnly: boolean;
  save?: (option: PersonalOption | null) => Promise<boolean>;
};

export const ChatModelContext = createContext<ModelSettings>({ locked: false, pending: false, localOnly: false });
export const useChatModelSettings = () => useContext(ChatModelContext);
