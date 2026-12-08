import { GlobalRegistrator } from "@happy-dom/global-registrator";

GlobalRegistrator.register({ url: "http://localhost/" });
document.insertBefore(document.implementation.createDocumentType("html", "", ""), document.documentElement);
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
