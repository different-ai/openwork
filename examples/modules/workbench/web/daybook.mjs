import { signIn } from "/access.mjs"
import { mountDaybook } from "./daybook-view.mjs"

mountDaybook(document, signIn())
