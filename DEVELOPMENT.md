# Development

Use Python 3.12+, Git and Node 22+. You need read access to the private
[framework repository](https://github.com/timkay/nicotine). The first
command fetches the commit in `nicotine.lock` using Git over SSH.
Set `NICOTINE_REPOSITORY` to a local Git checkout to work offline.

```sh
python3 build.py test
```

Source changes in this checkout are included when you rebuild. The builder
runs in a temporary workspace and writes local artifacts under `build/`.
It never publishes. Product versions and platform declarations live in
each app's `resource.json`.

For the commands below, set `SDK` to an existing Nicotine checkout with a
matching host scanner, platform engines and the Android runtime cache.
Use the [Nicotine build guide](https://github.com/timkay/nicotine/blob/main/docs/BUILD.md)
to prepare tools. Signed builds require an authorized key outside the
checkout, selected by `NICOTINE_BUNDLE_SIGNING_KEY`. Android builds need
the Android SDK, JDK and ARM64 engine. Do not commit keys or credentials.

```sh
python3 build.py linux --prebuilt "$SDK"
python3 build.py android --prebuilt "$SDK"
python3 build.py android --app relay-host --prebuilt "$SDK"
```

Use `windows` or `macos` instead of `linux` for the corresponding desktop
toolchain. See the [client notes](apps/relay/README.md) and
[Android host notes](apps/relay-host/README.md) for manual tests.
