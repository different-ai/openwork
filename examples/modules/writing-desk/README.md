# Writing Desk

A client-only module for starting a writing task in the chat composer. It changes the placeholder and tone and adds **Insert writing brief**. The button puts an editable template into the current draft. It does not send a message or make a server call, and it leaves the microphone untouched.

From the repository root, validate the manifest locally:

```sh
openwork dev examples/modules/writing-desk --once
```

In a test org with OpenWork modules enabled, install and approve the module, then open a chat. Check that the placeholder reads "What are you writing?", click **Insert writing brief**, and verify that the template appears in the draft and no message is sent.
