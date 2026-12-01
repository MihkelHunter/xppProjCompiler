---
name: xpp-ax2012
description: Work on Dynamics AX 2012 X++ code with the xppc tool. Use whenever the task involves X++ / AX2012 code, .xpo export files, .xpp method files, or a folder containing xppproj.json. It covers unpacking an .xpo into one file per method, editing, and building back to an importable .xpo.
---

# AX2012 X++ with xppc

The user writes AX2012 X++. `xppc` (on PATH as `xppc.cmd`; the README sits next to `xppc.js`) converts between an AOT `.xpo` export and a folder
with one `.xpp` file per method. **Never edit code inside a raw `.xpo`.** Unpack it, edit the `.xpp`
files, then build.

## Commands

```
xppc unpack <file.xpo> [outDir]      # .xpo -> project folder (refuses a non-empty src/)
xppc build  [projectDir] [-o out]    # folder -> build/<Project>.xpo (default from xppproj.json)
xppc new    <class|job> <Name> [projectDir]
xppc init   <ProjectName> [dir]
xppc roundtrip <file.xpo>            # check unpack+build gives a byte-identical file
```

Run `xppc build` after every change set and read its warnings. A build only proves the `.xpo`
assembles. **X++ is compiled by AX after the user imports the file**, so say that the code is
uncompiled and ask the user to report compiler errors.

## Project layout

```
xppproj.json        name, output path, element order, project nodeTypes
project.prn.xpo     original project definition (build adds nodes for new elements)
src/<TypeFolder>/<ElementName>/
  _meta.xpo         all non-code XPO (properties, form design, datasources, table fields...)
  <method>.xpp      element-level methods (classDeclaration, init, ...)
  DataSources/<ds>/<method>.xpp
  DataSources/<ds>/Fields/<field>/<method>.xpp
  Controls/<control>/<method>.xpp
```

The type folders are Classes, Tables, Maps, Views, Forms, Jobs, ExtendedDataTypes, BaseEnums, Queries,
MenuItems, Menus, Macros, SSRSReports, SecurityPrivileges, SecurityDuties and SecurityRoles. Unknown
element types use the raw XPO code as the folder name.

- **The file name is the method name.** To add a method, create `<name>.xpp` in a folder that a
  `METHODS` marker covers. To remove one, delete the file.
- `.xpp` files hold plain X++ (no `#` prefixes). They're UTF-8 with CRLF line endings; the build normalises line endings.
- `_meta.xpo` contains markers like `%%XPP-METHODS DataSources/X | init active`. Folder is left of the `|`,
  and method order is on the right. **Don't edit or remove the markers.** New method files are
  picked up without listing them. If a datasource or control has no marker, it has no `METHODS`
  block, and a new file there is ignored with a warning. In that case, tell the user to create one
  method in AX and re-export.
- Element properties in `_meta.xpo` are raw XPO (`Name   #Value` lines). Edit them only when asked,
  and keep the exact indentation.
- Create new classes and jobs with `xppc new`. Tables, forms, EDTs and enums are best created in AX and
  exported, because hand-writing their XPO metadata is error-prone.
- Importing never deletes from the AOT. When you delete a method or element, tell the user to delete
  it in AX too.

## AX2012 X++ rules to follow when writing code

- **AX2012, not D365FO.** Don't use `var`, `using`, namespaces, attributes on local code, `finally`, or
  string interpolation, and don't declare variables mid-method. All local declarations go at the top of the
  method, before any statement.
- In `select` statements, field lists come before the table. Use `firstonly`, `forupdate`, `exists join`,
  `notexists join`, `outer join`, `crosscompany`, and `while select ... { }`.
- Wrap writes in `ttsbegin; ... ttscommit;`. Use `select forupdate` before `update()`, and use
  `update_recordset`, `insert_recordset` and `delete_from` for set-based work.
- Call static methods as `Class::method()` and enum values as `NoYes::Yes`. Use compile-time functions
  like `tableNum()`, `fieldNum()`, `classStr()` and `methodStr()` instead of string names.
- Containers are 1-based: `conPeek(c, 1)`, `[a, b] = c`.
- Report messages with `info()`, `warning()`, `error()` and `checkFailed()`. Throw errors with `throw error("...")`.
- Forms: datasource methods call `super()`, and `ret = super();` is the common pattern.
- Match the existing style: 4-space indent, braces on their own lines, and any change-marker comments
  already in the code (initials, date, ticket number...). Ask which marker/ID to use for new changes
  if it isn't obvious.

## Finding things

Use Grep and Glob on `src/**/*.xpp` (code) and `src/**/_meta.xpo` (properties). The AOT outside the
exported project isn't available. Standard AX classes and tables (CustTable, InventDim, SysQuery,
WHS*/WMS* tables...) are referenced but not present, so don't guess their exact method signatures without
saying so.
