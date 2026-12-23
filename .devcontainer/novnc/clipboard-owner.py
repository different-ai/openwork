"""Refresh the guest X11 clipboard owner for each noVNC paste.

x11vnc reuses the same selection owner. Chromium can then paste its cached
previous value. Only respond to new CUT_BUFFER0 events on this X display;
there is no network listener and no access to the host clipboard.
"""
import subprocess
from Xlib import X, Xatom, display

screen = display.Display()
root = screen.screen().root
root.change_attributes(event_mask=X.PropertyChangeMask)
screen.flush()
while True:
    event = screen.next_event()
    if event.type != X.PropertyNotify or event.atom != Xatom.CUT_BUFFER0 or event.state != X.PropertyNewValue:
        continue
    prop = root.get_full_property(Xatom.CUT_BUFFER0, Xatom.STRING)
    if prop and prop.format == 8:
        subprocess.run(['xclip', '-in', '-selection', 'clipboard'], input=bytes(prop.value), check=True)
