import { render } from "@react-email/render"
import { renderEmailTemplate, type EmailTemplate, type EmailTemplateProps } from "./templates/index.js"

export function renderEmailHtml<Template extends EmailTemplate>(
  template: Template,
  props: EmailTemplateProps[Template],
) {
  return render(renderEmailTemplate(template, props))
}

export function renderEmailBodies<Template extends EmailTemplate>(
  template: Template,
  props: EmailTemplateProps[Template],
) {
  const component = renderEmailTemplate(template, props)
  return Promise.all([render(component), render(component, { plainText: true })])
}
