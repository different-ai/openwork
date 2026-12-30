"""Blender background worker. The operator owns the scene and the only output path."""
import base64
import json
import math
import secrets
import sys
import tempfile
from pathlib import Path

import bpy
from mathutils import Vector


PRESETS = {
    "window": ((-3.5, -3, 5), (1, .94, .84), 675, 4),
    "amber": ((-4, 1, 2.3), (1, .52, .25), 700, 2),
    "moon": ((3, 1, 3), (.45, .71, 1), 780, 2),
}
SHAPES = ("Flute", "Pebble")
DEFAULT = {"diameter": 124, "height": 160, "flutes": 28, "unit": "mm"}


def point(obj, target):
    obj.rotation_euler = (Vector(target) - obj.location).to_track_quat("-Z", "Y").to_euler()


def material(name, color):
    result = bpy.data.materials.new(name)
    result.diffuse_color = (*color, 1)
    if bpy.app.version < (5, 0, 0):
        result.use_nodes = True
    node = result.node_tree.nodes.get("Principled BSDF")
    node.inputs["Base Color"].default_value = (*color, 1)
    node.inputs["Roughness"].default_value = .37
    return result


def vessel(name, dimensions, glaze):
    """Revolve a closed, hollow profile with a foot, a rounded lip and exact external measurements."""
    h, radius = dimensions["height"] / 100, dimensions["diameter"] / 200
    ribs = dimensions["flutes"]
    assert dimensions["unit"] == "mm" and 65 <= h*100 <= 280 and 80 <= radius*200 <= 220 and 8 <= ribs <= 60
    swell = .91 if name == "Flute" else .57
    neck = .83 if name == "Flute" else .46
    profile = [
        (.08, 0, 0), (.62, 0, 0), (.67, .009, 0), (.68, .046, 0),
        (swell, .09, .35), (.99, .23, .9), (1, .37, 1),
        (.99, .55, 1), (swell, .76, 1), (neck, .92, .9),
        (neck, .98, .07), (neck - .006, .996, 0), (neck - .022, 1, 0),
        (neck - .061, 1, 0), (neck - .072, .99, 0), (neck - .08, .92, 0),
        (swell - .08, .76, 0), (.90, .4, 0), (.86, .22, 0),
        (swell - .11, .14, 0), (.63, .12, 0), (.07, .12, 0),
    ]
    vertices, faces = [], []
    steps = ribs * 8
    for k, (r, z, depth) in enumerate(profile):
        for i in range(steps):
            theta = 2 * math.pi * i / steps
            x = radius * (r - depth * .022 * (1 - math.cos(theta * ribs)))
            vertices.append((x * math.cos(theta), x * math.sin(theta), z * h))
            if k > 0:
                a = (k-1)*steps + i
                b = (k-1)*steps + (i+1) % steps
                faces.append((a, b, b+steps, a+steps))
    faces += [tuple(reversed(range(steps))), tuple(range(len(vertices)-steps, len(vertices)))]
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(vertices, [], faces)
    mesh.materials.append(glaze)
    for face in mesh.polygons:
        face.use_smooth = True
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    return obj


class Studio:
    def __init__(self, output):
        bpy.ops.wm.read_factory_settings(use_empty=True)
        scene = self.scene = bpy.context.scene
        scene.unit_settings.system = "METRIC"
        scene.unit_settings.scale_length = .1
        scene.unit_settings.length_unit = "MILLIMETERS"
        scene.render.engine = "CYCLES"
        scene.cycles.device = "CPU"
        scene.cycles.samples = 5
        scene.cycles.max_bounces = 3
        scene.cycles.use_denoising = True
        scene.render.resolution_x = 432
        scene.render.resolution_y = 396
        scene.render.resolution_percentage = 100
        scene.render.image_settings.file_format = "PNG"
        scene.render.image_settings.color_mode = "RGB"
        self.output = output
        scene.render.filepath = str(output)
        scene.world = bpy.data.worlds.new("Gallery")
        scene.world.color = (.25, .23, .24)
        bpy.ops.object.camera_add(location=(3.3, -5.6, 3.4))
        scene.camera = bpy.context.object
        scene.camera.data.type = "ORTHO"
        bpy.ops.mesh.primitive_plane_add(size=100)
        bpy.context.object.data.materials.append(material("Plaster", (.35, .32, .30)))
        bpy.ops.object.light_add(type="AREA", location=(2, -3, 2))
        fill = bpy.context.object
        fill.data.energy = 85
        fill.data.size = 3
        point(fill, (0, 0, .86))
        bpy.ops.object.light_add(type="AREA")
        self.light = bpy.context.object
        self.glaze = material("Celadon", (.18, .50, .45))
        self.objects = {name: vessel(name, DEFAULT, self.glaze) for name in SHAPES}
        self.id, self.revision, self.preview = secrets.token_hex(12), 0, None
        self.select(SHAPES[0])

    def inspect(self):
        obj = bpy.context.view_layer.objects.active
        return {"scene": self.id, "revision": self.revision, "object": obj.name, "light": self.preset,
                "objects": list(SHAPES), "energy": self.light.data.energy}

    def select(self, name):
        obj = self.objects[name]
        for other in self.objects.values():
            other.hide_render = other != obj
            other.select_set(other == obj)
        bpy.context.view_layer.objects.active = obj
        self.revision += 1
        self.preview = None
        self.illuminate(obj.get("preset", "window"))
        return self.inspect()

    def illuminate(self, preset):
        self.preset = preset
        location, color, watts, size = PRESETS[preset]
        self.light.location = location
        self.light.data.color = color
        self.light.data.energy = watts
        self.light.data.size = size
        target = (0, 0, bpy.context.object.dimensions.z * .46)
        point(self.light, target)
        point(self.scene.camera, target)
        self.scene.camera.data.ortho_scale = 1.55 * max(bpy.context.object.dimensions) + .45

    def draw(self, preset):
        self.illuminate(preset)
        bpy.ops.render.render(write_still=True)
        return base64.b64encode(self.output.read_bytes()).decode("ascii")

    def command(self, data):
        action = data["action"]
        if action == "inspect":
            return self.inspect()
        if action == "select":
            return self.select(data["object"])
        if action == "render":
            name = data["object"]
            obj = self.objects[name]
            mesh = obj.data
            bpy.data.objects.remove(obj, do_unlink=True)
            bpy.data.meshes.remove(mesh)
            self.objects[name] = vessel(name, data["dimensions"], self.glaze)
            bpy.context.view_layer.update()
            self.select(name)
            return {"png": self.draw(data["light"])}
        current = self.inspect()
        if any(current[key] != data[key] for key in ("scene", "revision", "object")):
            return {"error": "stale_scene"}
        if action == "compare":
            self.preview = secrets.token_hex(12)
            try:
                return {"preview": self.preview, **current, "images": {key: self.draw(key) for key in PRESETS}}
            finally:
                self.illuminate(current["light"])
        if action == "apply" and self.preview and data["preview"] == self.preview:
            self.illuminate(data["light"])
            bpy.context.object["preset"] = self.preset
            self.revision += 1
            self.preview = None
            return self.inspect()
        return {"error": "stale_scene"}


def emit(data):
    print("OPENWORK_SCENE " + json.dumps(data, separators=(",", ":")), flush=True)


with tempfile.TemporaryDirectory(prefix="openwork-render-") as session:
    studio = Studio(Path(session) / "view.png")
    emit({"ready": True})
    for line in sys.stdin:
        try:
            emit(studio.command(json.loads(line)))
        except Exception:
            emit({"error": "render_failed"})
