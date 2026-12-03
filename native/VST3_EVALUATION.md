# VST3 hosting: the licensing blocker is gone

**Status: UNBLOCKED. Engineering task, not a legal decision.**

## Correction to the earlier finding

An earlier pass in this repository concluded that VST3 hosting was blocked
because the Steinberg VST 3 SDK was dual-licensed GPLv3 / proprietary-agreement,
and that neither branch was a decision an engineer should take for the owner.

**That conclusion is obsolete.** Steinberg has relicensed the SDK under the MIT
licence. Verified directly against the source rather than taken on assertion:

```
$ curl -s https://raw.githubusercontent.com/steinbergmedia/vst3sdk/master/LICENSE.txt
MIT License

Copyright (c) 2026, Steinberg Media Technologies GmbH
...

$ curl -s https://api.github.com/repos/steinbergmedia/vst3sdk | jq .license.spdx_id
"MIT"

$ grep VERSION CMakeLists.txt
project(vstsdk VERSION 3.8.1
```

Every submodule hosting actually needs is MIT as well:

| component | licence |
| --- | --- |
| `vst3sdk` (3.8.1) | MIT |
| `vst3_pluginterfaces` | MIT |
| `vst3_base` | MIT |
| `vst3_public_sdk` | MIT |

## What that changes

| former concern | current position |
| --- | --- |
| GPLv3 would force ESL open-source | **Gone.** MIT is permissive; ESL's source stays closed. |
| A Steinberg agreement must be signed | **Gone.** No fee, no membership, no document, no expiry. |
| Redistribution restrictions | **One obligation:** retain the MIT copyright and permission notice for the SDK portions distributed. |
| Trademark | Only if ESL uses the VST name or logo in its branding. Using the SDK does not require it, and ESL does not need to. |

The earlier evaluation was correct for the licensing that existed when it was
written and wrong for the licensing that exists now. It is superseded rather
than quietly edited, so the reasoning trail stays auditable.

## Obligation ESL must actually meet

When ESL ships a build containing SDK-derived code, it must include the MIT
notice for those portions. That is a `THIRD_PARTY_LICENSES` entry, not an
architectural constraint.

ESL will **not** use the VST name or logo in its own branding, so Steinberg's
trademark guidelines do not apply.

## Architectural position, unchanged

Nothing needs redesigning to accept VST3, which was the point of keeping the
boundary clean while it was blocked:

* the graph already treats a plugin as a node that declares a latency, so a
  VST3 node drops into the same compensation machinery AU nodes use —
  `PluginNode` is the shape, only the host implementation differs;
* the session format already reserves `plugin` on every node and a `plugins`
  array on the session, with no AU-specific fields;
* `AudioUnitHost` was deliberately never generalised into a fake "plugin"
  abstraction. A `VST3Host` sits beside it sharing the node interface rather
  than being forced under a common base class.

## Still true, and still enforced

Discovery is not hosting. Until a `VST3Host` actually loads a module, negotiates
a bus arrangement and processes real samples, every catalogue entry keeps
`hosted: false`, the `IEslAudioNode` / `PluginNodeState` unions keep admitting
only `'native' | 'au'`, and `CAPABILITIES.md` keeps saying VST3 hosting is
unsupported. Those flip when the audio flows, not when the licence changes.
