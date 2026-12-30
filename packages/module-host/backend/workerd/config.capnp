using Workerd = import "/workerd/workerd.capnp";

const config :Workerd.Config = (
  services = [
    (name = "internet", network = (allow = [])),
    (name = "caller", worker = (
      compatibilityDate = "2026-09-01",
      compatibilityFlags = ["nodejs_compat"],
      modules = [(name = "caller.mjs", esModule = embed "caller.mjs")],
      bindings = [
        (name = "BACKEND", service = "echo"),
        (name = "APPROVED_DIGEST", text = "063433ad6d87028aeeddbb1053384f9edaaa57a30f81db184c76f337fd4d2e5e"),
        (name = "TOKEN", text = "fixture-only")
      ]
    )),
    (name = "echo", worker = (
      compatibilityDate = "2026-09-01",
      modules = [(name = "echo.mjs", esModule = embed "echo.mjs")],
      bindings = [
        (name = "TOKEN", text = "fixture-only"),
        (name = "DESCRIPTOR", json = embed "echo.json")
      ]
    ))
  ]
);
