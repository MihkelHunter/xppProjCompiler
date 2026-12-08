# xppc — edit AX2012 X++ in your own editor

`xppc` turns an AX2012 `.xpo` export into a folder with **one `.xpp` file per method**,
and builds that folder back into a single `.xpo` you import in the AOT.
`unpack` → `build` reproduces the original file byte for byte.

Requires Node.js (no packages). Add this folder to `PATH` so `xppc` (via `xppc.cmd`) works anywhere.

## Setup (for coworkers)

1. Install [Node.js](https://nodejs.org) (LTS is fine). Check with `node --version`.
2. Copy or clone this folder somewhere permanent, e.g. `C:\Tools\xppc`.
3. Add that folder to your **user** PATH (it only appends this folder):
   ```powershell
   $dir = 'C:\Tools\xppc'
   $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)
   $p = $key.GetValue('Path', '', 'DoNotExpandEnvironmentNames')   # keeps %VARS% unexpanded
   if (($p -split ';') -notcontains $dir) {
     $key.SetValue('Path', ($p.TrimEnd(';') + ";$dir").TrimStart(';'), 'ExpandString')
   }
   $key.Close()
   ```
   Open a new terminal and run `xppc` — it should print its usage.
4. Optional: set up your editor ([Editors](#editors)) and the Claude Code skill ([Claude Code](#claude-code)).

## Workflow

```powershell
# 1. Export your project from AX (right-click project > Export) and unpack it
xppc unpack SharedProject_MyProject.xpo MyProject
cd MyProject

# 2. Edit .xpp files in nvim/Sublime. Add/remove methods by adding/removing files.
xppc new class MyHelper         # scaffold a new class
xppc new job   MyTestJob        # scaffold a new job

# 3. Build and import build\<Project>.xpo in AX
xppc build
```

Use `xppc roundtrip file.xpo` to check that a given export survives unpack/build unchanged.

## Layout

```
MyProject/
  xppproj.json                 project name, output path, element order, project node types
  project.prn.xpo              original project definition (nodes for new elements are added on build)
  src/
    Forms/MyForm/
      _meta.xpo                everything that isn't code: properties, design, datasources...
      classDeclaration.xpp     form-level methods
      init.xpp
      DataSources/MyForm/active.xpp
      DataSources/MyForm/Fields/ItemId/modified.xpp
      Controls/ButtonRefresh/clicked.xpp
    Classes/MyHelper/
      _meta.xpo
      classDeclaration.xpp
      run.xpp
```

Type folders: Tables, Maps, Views, ExtendedDataTypes, BaseEnums, Classes, Forms, Queries, Jobs, Macros,
MenuItems, Menus, SSRSReports, SecurityPrivileges, SecurityDuties, SecurityRoles. Element types not in that
list use their raw XPO code (`***Element: XXX`) as the folder name.

- **Method name = file name.** Drop a new `foo.xpp` into a folder that already has methods
  (or into the element folder) and it becomes method `foo`. Existing methods keep their order; new ones are appended alphabetically.
- `_meta.xpo` is ordinary XPO text with `%%XPP-METHODS <folder> | <method order>` markers where the code was.
  You can edit properties there (labels, field lists, control properties) if you know the XPO format.
- Commit `src/`, `xppproj.json` and `project.prn.xpo` to git; ignore `build/`.

## Limitations

- **Importing never deletes.** Removing a method file or element folder drops it from the `.xpo`,
  but AX keeps the old one in the AOT; delete it there yourself. `build` warns when this happens.
- No compile/type check — that still happens in AX after import. Check the compiler output there.
- Adding methods to a datasource/control that had none needs a `METHODS` block in `_meta.xpo`
  (easiest: add one empty method in AX, export, re-unpack — or copy the marker pattern).
- New tables, forms, EDTs etc. are easiest to create in AX and export once; after that, edit them here.
- New elements get a project node next to the existing ones of their type (so in the right project group).
  The node ids for tables, maps, views, EDTs (string, real, enum, UTC date-time), base enums, classes, forms,
  jobs, macros, menus, menu items, SSRS reports and security privileges/duties/roles come from a real export.
  For other types (e.g. integer or date EDTs, queries) add `"nodeTypes": {"<CODE>": {"utilType": N, "nodeType": N}}`
  to `xppproj.json`; `unpack` fills it in when the export has one. Without it the element is still imported,
  just not listed in the project.

## Editors

X++ is close enough to C# that the C# highlighters work well for most code
(`while select`, `ttsbegin` etc. aren't C#, so they get extra handling where possible).

**Neovim** — copy `editor/nvim/xpp.lua` to `%LOCALAPPDATA%\nvim\plugin\` (or `lua\plugins\` with LazyVim). It
maps `*.xpp` to the `cs` filetype (tree-sitter `c_sharp` or the classic syntax), highlights X++-only keywords,
sets 4-space CRLF, and adds `:XppBuild` (output goes to the quickfix list).

**Sublime Text** — copy `editor/sublime/C#.sublime-settings` to
`%APPDATA%\Sublime Text\Packages\User\` (merge if you already have one). `*.xpp` then opens as C#.
Also copy `editor/sublime/xppc.sublime-build` there, then Tools > Build System > xppc and Ctrl+B builds.

**LazyVim note** — when `xpp.lua` is in `lua\plugins\`, it also tells LazyVim to install the C#
tree-sitter parser. Without that parser nvim falls back to the old regex highlighting, which colours very little.
If you use `plugin\` instead, run `:TSInstall c_sharp` once.

## Compile in AX from the command line

`ax-compile.ps1` imports a project into an AX 2012 AOS and compiles it with no AX window to click through.
It prints the compiler output as `\path(line,col): error|warning: message`. A run takes about 20–30 s.
It drives your normal AX client (`Ax32.exe` with an autorun script), so it needs the AX 2012 client
installed and a client config (`.axc`) for the AOS. **Use a dev environment**: every run imports into the AOT.

Setup, once:

```powershell
# 1. Point it at your DEV client config (user environment variable)
[Environment]::SetEnvironmentVariable('XPPC_AX_CONFIG', '\\server\share\AX6_DEV.axc', 'User')
# 2. Install the helper class XppcCompileRunner in that AOS (new terminal, so the variable is set)
ax-compile -ProjectDir C:\Tools\xppc\ax-runner -Note "install compile helper"
```

Optional settings: `XPPC_AX_RUNNER` (helper class name, if you imported it under another name),
`XPPC_AX_LOGDIR` (log folder, default `%USERPROFILE%\.xppc\ax-import-log`), and `XPPC_AX32` (`Ax32.exe` path).
Parameters `-Config`, `-Runner`, `-LogDir` and `-Ax32` override them for one run.

```powershell
ax-compile -Note "why"                        # in a project folder: xppc build, import, compile
ax-compile -Xpo foo.xpo -Elements '\Classes\Foo'
ax-compile -NoImport -Elements '\Classes\Foo','\Data Dictionary\Tables\Bar'   # compile only
```

Exit code 0 means clean, 1 means compile errors, and 2 means the helper didn't run. `-Raw` shows the full AX logs.

**Import log.** Every run adds a row to `<log>\imports.csv` with the time, who ran it, the AOS, the imported
elements, the result and the `-Note`. It also keeps a folder `<log>\runs\<time>_<project>\` with the exact
`.xpo` that was imported, plus AX's logs. To undo a change, import an earlier run's `.xpo`.

Limits:
- Importing never deletes from the AOT.
- Only the project's own elements are compiled, so errors in code outside the project that calls them don't show.
- Menu items and security objects are imported but not compiled.
- A dialog that AX can't suppress makes the run time out (default 900 s, set with `-TimeoutSec`).

## Claude Code

`claude/skills/xpp-ax2012/SKILL.md` teaches Claude Code how to work with this tool: unpack instead of
editing raw `.xpo` files, edit `.xpp` files, run `xppc build`, and write AX2012-compatible X++
(no D365-only syntax, declarations at the top of methods, and so on). If `XPPC_AX_CONFIG` is set up
([Compile in AX](#compile-in-ax-from-the-command-line)), Claude also compiles its changes in that AOS
and fixes the compiler errors itself. Every import it makes shows up in the import log.

Install it for yourself, so it works in every folder:

```powershell
Copy-Item -Recurse claude\skills\xpp-ax2012 "$env:USERPROFILE\.claude\skills\"
```

Or, to share it through a code repo, copy it to `<repo>\.claude\skills\xpp-ax2012\` there. Then everyone
using Claude Code in that repo gets it. Claude loads the skill automatically when X++ work comes up (new sessions only).
Edit `SKILL.md` to add your team's own conventions (naming prefixes, change-marker format).

## License

MIT, see [LICENSE](LICENSE).
