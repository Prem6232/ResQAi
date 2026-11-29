"""Generate infra/osrm/profiles/responder_car.lua from the stock osrm-backend car.lua.

Usage:  python build_profile.py <path-to-stock-car.lua>

Adds an excludable `narrow` road class (residential / service / living_street /
track / path, or width < 4.5 m) so the API can ask OSRM for `exclude=narrow`
and route responders over main roads, falling back to all roads only when no
main-road route exists.
"""
import pathlib
import sys

CLASSES = "'toll', 'motorway', 'ferry', 'restricted', 'tunnel'"
EXCLUDABLE = "        Set {'ferry'}\n    },"
HANDLER_ANCHOR = "    WayHandlers.classes,\n"
HOOK = """
    -- ResQAi: tag narrow lanes so responders can route around them (exclude=narrow)
    function(profile, way, result, data)
      local hw = data.highway
      local narrow = (hw == 'residential' or hw == 'service' or hw == 'living_street'
                      or hw == 'track' or hw == 'path')
      if not narrow then
        local w = tonumber(way:get_value_by_key('width'))
        if w and w < 4.5 then narrow = true end
      end
      if narrow then
        result.forward_classes['narrow'] = true
        result.backward_classes['narrow'] = true
      end
    end,
"""


def main(src_path: str) -> None:
    src = pathlib.Path(src_path).read_text(encoding="utf-8").replace("\r\n", "\n")
    for needle in (CLASSES, EXCLUDABLE, HANDLER_ANCHOR):
        assert needle in src, f"stock profile missing: {needle!r}"
    src = src.replace(CLASSES, CLASSES + ", 'narrow'", 1)
    src = src.replace(EXCLUDABLE, "        Set {'ferry'},\n        Set {'narrow'}\n    },", 1)
    src = src.replace(HANDLER_ANCHOR, HANDLER_ANCHOR + HOOK, 1)
    out = pathlib.Path(__file__).parent / "profiles" / "responder_car.lua"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(
        "-- Derived from osrm-backend car.lua; adds excludable 'narrow' class for ResQAi responder routing.\n" + src,
        encoding="utf-8",
    )
    print("wrote", out)


if __name__ == "__main__":
    main(sys.argv[1])
