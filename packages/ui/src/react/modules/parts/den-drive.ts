export type Parts = {
  /** @preserve */
  "dashboard.organization.drives": { title: string }
  /** @preserve */
  "dashboard.organization.drives.readOnly": {}
  /** @preserve */
  "dashboard.organization.drives.loading": {}
  /** @preserve */
  "dashboard.organization.drives.connection": {}
  /** @preserve */
  "dashboard.organization.drives.connection.edit": {}
  /** @preserve */
  "dashboard.organization.drives.editor": { disabled: boolean }
  /** @preserve */
  "dashboard.organization.drives.editor.endpoint": {}
  /** @preserve */
  "dashboard.organization.drives.editor.region": {}
  /** @preserve */
  "dashboard.organization.drives.editor.bucket": {}
  /** @preserve */
  "dashboard.organization.drives.editor.prefix": {}
  /** @preserve */
  "dashboard.organization.drives.editor.accessKey": {}
  /** @preserve */
  "dashboard.organization.drives.editor.secretKey": {}
  /** @preserve */
  "dashboard.organization.drives.editor.quota": {}
  /** @preserve */
  "dashboard.organization.drives.editor.directUploads": {}
  /** @preserve */
  "dashboard.organization.drives.editor.pathStyle": {}
  /** @preserve */
  "dashboard.organization.drives.editor.enable": {}
  /** @preserve */
  "dashboard.organization.drives.editor.discard": { disabled: boolean }
  /** @preserve */
  "dashboard.organization.drives.editor.save": { disabled: boolean }
  /** @preserve */
  "dashboard.organization.drives.success": {}
  /** @preserve */
  "dashboard.organization.drives.error": {}
  /** @preserve */
  "dashboard.organization.drives.error.retry": { label: string }
  /** @preserve */
  "dashboard.drive.artifact.breadcrumbs": {}
  /** @preserve */
  "dashboard.drive.artifact.breadcrumbs.home": { label: string }
  /** @preserve */
  "dashboard.drive.artifact.heading": {}
  /** @preserve */
  "dashboard.drive.artifact.refresh": { disabled: boolean; label: string }
  /** @preserve */
  "dashboard.drive.artifact.open": { label: string }
  /** @preserve */
  "dashboard.drive.artifact.error": {}
  /** @preserve */
  "dashboard.drive.artifact.loading": {}
  /** @preserve */
  "dashboard.drive.artifact.preview": { title: string }
  /** @preserve */
  "dashboard.drive.artifact.sync": {}
  /** @preserve */
  "dashboard.drive.artifact.storage": { title: string }
  /** @preserve */
  "dashboard.drive.artifact.storage.app": { title: string }
  /** @preserve */
  "dashboard.drive.artifact.storage.database": { title: string }
  /** @preserve */
  "dashboard.drive.workspace.heading": { title: string }
  /** @preserve */
  "dashboard.drive.workspace.refresh": { disabled: boolean; label: string }
  /** @preserve */
  "dashboard.drive.workspace.cancel": { disabled: boolean; label: string }
  /** @preserve */
  "dashboard.drive.workspace.error": {}
  /** @preserve */
  "dashboard.drive.workspace.loading": {}
  /** @preserve */
  "dashboard.drive.workspace.incomplete": {}
  /** @preserve */
  "dashboard.drive.workspace.search": {}
  /** @preserve */
  "dashboard.drive.workspace.search.input": { disabled: boolean; placeholder: string }
  /** @preserve */
  "dashboard.drive.workspace.search.submit": { disabled: boolean; label: string }
  /** @preserve */
  "dashboard.drive.workspace.empty": {}
  /** @preserve */
  "dashboard.drive.workspace.list": {}
  /** @preserve */
  "dashboard.drive.workspace.list.row": {}
  /** @preserve */
  "dashboard.drive.workspace.list.row.save": {}
  /** @preserve */
  "dashboard.drive.workspace.more": { disabled: boolean; label: string }
  /** @preserve */
  "dashboard.drive.workspace.replace": {}
  /** @preserve */
  "dashboard.drive.loading": {}
  /** @preserve */
  "dashboard.drive.unavailable": {}
  /** @preserve */
  "dashboard.drive.artifact": {}
  /** @preserve */
  "dashboard.drive.saved": {}
  /** @preserve */
  "dashboard.drive.browser": {}
  /** @preserve */
  "dashboard.drive.heading": { title: string }
  /** @preserve */
  "dashboard.drive.refresh": { disabled: boolean; label: string }
  /** @preserve */
  "dashboard.drive.newFolder": { disabled: boolean; label: string }
  /** @preserve */
  "dashboard.drive.upload": { disabled: boolean; label: string }
  /** @preserve */
  "dashboard.drive.upload.input": {}
  /** @preserve */
  "dashboard.drive.requests.expired": {}
  /** @preserve */
  "dashboard.drive.requests": {}
  /** @preserve */
  "dashboard.drive.requests.row": {}
  /** @preserve */
  "dashboard.drive.requests.row.decline": {}
  /** @preserve */
  "dashboard.drive.requests.row.allow": {}
  /** @preserve */
  "dashboard.drive.breadcrumbs": {}
  /** @preserve */
  "dashboard.drive.breadcrumbs.home": { disabled: boolean; label: string }
  /** @preserve */
  "dashboard.drive.breadcrumbs.folder": { disabled: boolean }
  /** @preserve */
  "dashboard.drive.search": { placeholder: string }
  /** @preserve */
  "dashboard.drive.folder": {}
  /** @preserve */
  "dashboard.drive.folder.name": { disabled: boolean; placeholder: string }
  /** @preserve */
  "dashboard.drive.folder.cancel": { disabled: boolean; label: string }
  /** @preserve */
  "dashboard.drive.folder.create": { disabled: boolean; label: string }
  /** @preserve */
  "dashboard.drive.error": {}
  /** @preserve */
  "dashboard.drive.error.retry": { label: string }
  /** @preserve */
  "dashboard.drive.progress": {}
  /** @preserve */
  "dashboard.drive.success": {}
  /** @preserve */
  "dashboard.drive.browser.loading": {}
  "dashboard.drive.empty": {}
  /** @preserve */
  "dashboard.drive.list": {}
  /** @preserve */
  "dashboard.drive.list.row": { kind: "file" | "folder" | "artifact" | "agent" | "workbot" | "workspace" }
  /** @preserve */
  "dashboard.drive.list.row.open": { disabled: boolean }
  /** @preserve */
  "dashboard.drive.list.row.launch": {}
  /** @preserve */
  "dashboard.drive.list.row.details": {}
  /** @preserve */
  "dashboard.drive.list.row.download": { disabled: boolean }
  /** @preserve */
  "dashboard.drive.list.row.remove": { disabled: boolean }
  /** @preserve */
  "dashboard.drive.more": { disabled: boolean; label: string }
  /** @preserve */
  "dashboard.drive.usage": { label: string }
  /** @preserve */
  "dashboard.drive.confirm": {}
  /** @preserve */
  "dashboard.drive.saved.breadcrumbs": {}
  /** @preserve */
  "dashboard.drive.saved.breadcrumbs.home": { label: string }
  /** @preserve */
  "dashboard.drive.workspace": {}
  /** @preserve */
  "dashboard.drive.saved.heading": { title: string }
  /** @preserve */
  "dashboard.drive.saved.refresh": { disabled: boolean; label: string }
  /** @preserve */
  "dashboard.drive.saved.add": { label: string }
  /** @preserve */
  "dashboard.drive.saved.workbot": { label: string }
  /** @preserve */
  "dashboard.drive.saved.computers": { label: string }
  /** @preserve */
  "dashboard.drive.saved.error": {}
  /** @preserve */
  "dashboard.drive.saved.loading": {}
  "dashboard.drive.saved.empty": {}
  /** @preserve */
  "dashboard.drive.saved.list": {}
  /** @preserve */
  "dashboard.drive.saved.list.row": {}
  /** @preserve */
  "dashboard.drive.saved.list.row.download": { disabled: boolean }
  /** @preserve */
  "dashboard.drive.saved.list.row.remove": { disabled: boolean }
  /** @preserve */
  "dashboard.drive.saved.more": { disabled: boolean; label: string }
  /** @preserve */
  "dashboard.drive.saved.confirm": {}
}
