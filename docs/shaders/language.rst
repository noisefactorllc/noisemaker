.. _shader-language:

Polymorphic DSL
===============

Polymorphic is the high-level language for the Noisemaker Rendering Pipeline. It supports live-coded visuals through function chains that evaluate to native shader graphs. The DSL lets users define complex, multi-pass effects declaratively.

The language compiles to an ordered array of render passes that the GPU executes.
Each valid program must write its generator chains to explicit outputs.
These outputs let the pipeline connect passes and manage double-buffered
surfaces deterministically.

Grammar
-------

.. code-block:: none

   Program        ::= Ignored SearchDirective ( Ignored HeaderDirective )* ( Ignored Statement )* ( Ignored RenderDirective )? Ignored
   HeaderDirective::= ShadersDirective | GamutDirective | SeedDirective | MigrationDirective   // Each at most once, in any order
   SearchDirective::= 'search' Namespace ( ',' Namespace )*
   Namespace      ::= Ident | Keyword
   ShadersDirective ::= 'shaders' '1' ( '.' ShadersVersionPart ( '.' ShadersVersionPart )? )?
   ShadersVersionPart ::= '0' | NonZeroDigit Digit*
   SeedDirective  ::= 'seed' Digit+
   GamutDirective ::= 'gamut' 'p3'
   MigrationDirective ::= 'migration' Digit+
   Statement      ::= VarAssign | ChainStmt | CameraStmt | IfStmt | Break | Continue | Return
   CameraStmt     ::= CameraCall
   RenderDirective::= 'render' '(' OutputRef ')'
   Block          ::= '{' ( Statement ';'* )* '}'
   IfStmt         ::= 'if' '(' Expr ')' Block ('elif' '(' Expr ')' Block)* ('else' Block)?
   Break          ::= 'break'
   Continue       ::= 'continue'
   Return         ::= 'return' Expr?
   VarAssign      ::= 'let' Ident '=' Expr
   ChainStmt      ::= Chain
   Chain          ::= Call ( Comment* '.' Comment* ChainElement )*
   ChainElement   ::= Call | WriteCall | Write3DCall | SubchainCall
   SubchainCall   ::= 'subchain' '(' SubchainArgs? ')' '{' ( Comment* '.' Comment* Call )+ Comment* '}'
   SubchainArgs   ::= String | SubchainPair ( ','? SubchainPair )* ','?
   SubchainPair   ::= Ident ':' String
   WriteCall      ::= 'write' '(' WriteTarget ElementId? ')'
   WriteTarget    ::= OutputRef | XyzRef | VelRef | RgbaRef | MeshRef | 'none'
   Write3DCall    ::= 'write3d' '(' ( VolRef | OutputRef | Ident ) ',' ( GeoRef | OutputRef | Ident ) ElementId? ')'
   ElementId      ::= ',' '_id' ':' String
   Call           ::= Ident '(' ArgList? ')'
   ArgList        ::= Expr ( ',' Expr )* ','? | Kwarg ( ',' Kwarg )* ','? | MixedArgs
   MixedArgs      ::= Arg ( ',' Arg )* ','?  (experimental)
   Arg            ::= Kwarg | Expr
   Kwarg          ::= Ident ':' Expr
   Expr           ::= Term ( ( '+' | '-' ) Term )*
   Term           ::= Unary ( ( '*' | '/' | '%' ) Unary )*
   Unary          ::= ( '+' | '-' )* Primary
   Primary        ::= Number | 'Math.PI' | String | Boolean | Color | Array | Func | Ident | Member
                    | RandomCall | Chain | Object | SurfaceRef | '(' Expr ')'
   RandomCall     ::= ( 'rand' | 'randInt' | 'pick' | 'chance' | 'randColor' | 'choices' ) '(' ArgList? ')'
   Object         ::= '{' ( Ident ':' Expr ( ',' Ident ':' Expr )* ','? )? '}'  (experimental)
   Array          ::= '[' ( Expr ( ',' Expr )* )? ']'
   Member         ::= Ident ( '.' Segment )+
   SceneCall      ::= 'scene' '(' SceneArg ( ',' SceneArg )* ')'  (experimental)
   SceneArg       ::= Kwarg | CameraCall | LightCall | EnvironmentCall | FogCall | GiCall | NodeChain
   SceneSignal    ::= 'time' | ( 'map' | 'snoise' | 'sin' | 'cos' | 'tan' | 'abs' | 'min' | 'max' | 'pow' | 'sqrt' | 'floor' | 'ceil' | 'round' | 'fract' ) '(' ArgList ')'  (experimental)
   StatefulSignal ::= ( 'interp' | 'smooth' | 'inertia' | 'pulse' | 'hold' | 'counter' | 'integrate' | 'select' ) '(' ArgList ')'  (experimental)
   SceneColor     ::= 'hsl' '(' ArgList? ')' | 'colorMix' '(' ArgList ')'  (experimental)
   CameraCall     ::= 'camera' '(' ( Kwarg ( ',' Kwarg )* ','? )? ')'
   SceneProjection ::= 'projection' ':' ( '"perspective"' | '"orthographic"' )  (experimental)
   LightShadow    ::= 'shadow' ':' ( 'true' | 'false' )  (experimental)
   GroupCall      ::= 'group' '(' ( GroupArg ( ',' GroupArg )* ','? )? ')'
   GroupArg       ::= Kwarg | NodeChain | GroupView
   GroupView      ::= CameraCall | LightCall  (experimental)
   FogCall        ::= 'fog' '(' ( Kwarg ( ',' Kwarg )* ','? )? ')'  (experimental)
   GiCall         ::= 'gi' '(' ( Kwarg ( ',' Kwarg )* ','? )? ')'  (experimental)
   NonSolidCall   ::= ( 'billboard' | 'sprite' | 'line' | 'ribbon' ) '(' ArgList? ')'  (experimental)
   NodeChain      ::= ( MeshCall | NonSolidCall | VolumeCall | GroupCall | ReplicateCall | IterateCall | ScatterCall | EchoCall ) ( '.' NodeLink )*
   ScatterCall    ::= 'scatter' '(' ( Kwarg ',' )* NodeChain ( ',' NodeChain )* ','? ')'  (experimental)
   EchoCall       ::= 'echo' '(' ( Kwarg ',' )* NodeChain ( ',' NodeChain )* ','? ')'  (experimental)
   ReplicateCall  ::= 'replicate' '(' ( Kwarg ',' )* NodeChain ( ',' NodeChain )* ','? ')'  (experimental)
   IterateCall    ::= 'iterate' '(' IterateBinder ( ',' NodeChain )* ','? ')'  (experimental)
   IterateBinder  ::= Ident ':' Expr  (experimental)
   MeshCall       ::= 'mesh' '(' ( MeshPrimitive | ExtendedMeshPrimitive | LoadedMeshRef ) ( ',' Kwarg )* ','? ')'
   MeshPrimitive  ::= '"sphere"' | '"box"' | '"plane"' | '"cylinder"' | '"torus"'
   ExtendedMeshPrimitive ::= '"cone"' | '"capsule"' | '"icosphere"' | '"grid"'  (experimental)
   LoadedMeshRef  ::= 'mesh' ( '0'…'7' )  (experimental)
   VolumeCall     ::= 'volume' '(' ArgList ')'  (experimental)
   NodeLink       ::= MaterialCall | 'reflector' '(' ')' | WireframeLink | DeformLink
   DeformLink     ::= 'deform' '(' Kwarg ( ',' Kwarg )* ','? ')'  (experimental)
   WireframeLink  ::= 'wireframe' '(' ArgList? ')'  (experimental)
   MaterialCall   ::= 'material' '(' MaterialSpec ')'
   MaterialSpec   ::= ( 'solid' | 'surface' ) '(' ArgList? ')' ( '.' MaterialTerm )*
   MaterialTerm   ::= ( 'pbr' | 'emit' ) '(' ArgList? ')' | MaterialBlend
   MaterialBlend  ::= 'blend' '(' ArgList? ')'  (experimental)
   Func           ::= '(' ')' '=>' Expr
   SurfaceRef     ::= OutputRef | SourceRef | VolRef | GeoRef | XyzRef | VelRef | RgbaRef | MeshRef
   OutputRef      ::= 'o' OutputDigit
   VolRef         ::= 'vol' Digit+
   GeoRef         ::= 'geo' Digit+
   XyzRef         ::= 'xyz' Digit+
   VelRef         ::= 'vel' Digit+
   RgbaRef        ::= 'rgba' Digit+
   MeshRef        ::= 'mesh' Digit+
   SourceRef      ::= 's' Digit+
   Ident          ::= ( Letter | '_' ) ( Letter | Digit | '_' )*
   Keyword        ::= 'let' | 'render' | 'write' | 'write3d' | 'true' | 'false' | 'if' | 'elif' | 'else'
                    | 'break' | 'continue' | 'return' | 'search' | 'subchain'
   Segment        ::= Ident | SurfaceRef | ( Keyword - 'search' )
   Number         ::= Digit+ ( '.' Digit+ )? | '.' Digit+
   String         ::= '"' ( '\' AnyChar | [^"\\\n] )* '"' | "'" ( '\' AnyChar | [^'\\\n] )* "'" | '"""' .* '"""'
   Digit          ::= '0'…'9'
   NonZeroDigit   ::= '1'…'9'
   OutputDigit    ::= '0'…'7'
   Letter         ::= 'A'…'Z' | 'a'…'z'
   Boolean        ::= 'true' | 'false'
   Color          ::= '#' HexDigit{3} | '#' HexDigit{6} | '#' HexDigit{8}
   HexDigit       ::= Digit | 'A'…'F' | 'a'…'f'
   Comment        ::= '//' [^\n]* | '/*' .* '*/'
   Ignored        ::= ( Comment | ';' )*

An ``Ident`` is never a ``Keyword``. A ``Namespace`` must name a registered
namespace. Otherwise the parser reports ``P004``.
``Chain`` in ``Primary`` cannot contain ``WriteCall`` or ``Write3DCall``
(``P005``). Positional and keyword arguments may be mixed in ordinary calls.

``VolumeCall`` is an ordinary ``ArgList`` constrained by the scene compiler
rather than by the grammar: it takes exactly one positional argument, a volume
reference ``( VolRef | Ident )`` naming ``vol0``–``vol7`` — written directly or
reached through a ``let`` binding — and every other argument is a keyword.
Positional and keyword arguments may appear in any order, and a trailing comma
is permitted, as they are in any other ``ArgList``. Keyword *values* are
constrained there too, not by the grammar: ``mode`` is an ordinary ``String`` to
the parser and one of ``"smooth"`` or ``"voxel"`` to the compiler. See
:ref:`shader-scene` for the keyword set.

.. stability:begin grammar

Productions marked ``(experimental)`` are experimental. See :ref:`shader-experimental`.

.. stability:end grammar

``SceneCall`` and everything reachable from it (``SceneArg``, ``FogCall``,
``ReplicateCall``, ``IterateCall``, ``IterateBinder``, ``NodeChain``,
``VolumeCall``, ``NodeLink``, ``MaterialCall``, ``MaterialSpec`` and
``MaterialTerm``) form the scene vocabulary: see :ref:`shader-scene`.
``CameraCall`` is both a ``SceneArg`` and, as ``CameraStmt``, a statement of a
program with no scene: see :ref:`shader-language-camera`. Within scene
keywords, ``osc()``, ``midi()`` and ``audio()`` descriptors may also be placed
in ``vec2(...)`` and ``vec3(...)`` component vectors for the expanded scene
binding table: see :ref:`shader-scene-bindings`.

.. _shader-language-object-literals:

``Object`` was added to serve them. No call takes an object as a value yet.

.. stability:begin lang.objectLiteral

.. note::

   Experimental. Complete and supported in Noisemaker 1.x, outside the 1.x stability guarantee. It seeds the Noisemaker 2.x feature set. See :ref:`shader-experimental`.

.. stability:end lang.objectLiteral

.. code-block:: none

  search synth

  let look = { tint: [0.8, 0.95, 1], roughness: 0.65 }

  scene(mesh("sphere")).write(o0)
  render(o0)

A ``let`` can hold an object literal, and the literal is kept when the program
is re-emitted from its parsed form. An effect parameter given an object
reports it or falls back to its default, and ``scene()`` reports one as an
error wherever it reads a value.

**Precedence & Associativity:**


* ``*``, ``/`` have higher precedence than ``+``, ``-``.
* Operators are left-associative.
* Parentheses ``()`` override precedence.

**Output Materialization:**


* Any chain that begins with a generator **must** terminate with ``.write(<surface>)``. Omitting the terminal ``.write()`` yields diagnostic ``S006``.
* A chain that extends an existing surface may omit ``.write()`` only inside another chain that eventually writes to a surface.
  For example, an extending chain can read through ``read(o0)`` and apply additional nodes.

**Chainable Writes:**


* ``.write(<surface>)`` can appear **anywhere** in a chain, including mid-chain.
* A mid-chain ``.write()`` writes the current result to the specified surface.
  It **passes the texture through** to the next node.
* Multiple ``.write()`` calls in a single chain write to multiple surfaces.
* **Chains must still terminate with** ``.write()`` — mid-chain writes alone are not sufficient.
* Example: ``noise().write(o0).blur().write(o1)`` writes the noise to ``o0``, then blurs and writes the result to ``o1``.

**Generators:**
An effect chain that creates new content starts with a generator. The passes in a generator consume none of the pipeline inputs that
``isStarterEffect()`` recognizes:

- ``inputTex``
- ``inputTex3d``
- Direct surface references ``o0`` through ``o7``

The ``read()`` and ``read3d()`` operations are separate
built-in ways to start from existing surfaces.


* Generator examples (non-exhaustive): ``noise``, ``solid``, ``media``.
* Pass inputs determine generator classification. An effect may declare
  explicit non-pipeline inputs and still be a generator.

**Colors:**
Hex colors support 3, 6, or 8 digits: ``#RGB``, ``#RRGGBB``, ``#RRGGBBAA``. Alpha defaults to ``FF`` (1.0) if omitted.

**Strings:**
Strings use double or single quotes: ``"hello"`` or ``'hello'``. A backslash and the character after it do not end the string, so ``"say \"hi\""`` is one string. A quoted string cannot contain a newline. For multi-line strings, use triple quotes: ``"""line1\nline2\nline3"""``. Triple-quoted strings preserve embedded newlines. This is useful for the ``text`` effect:

.. code-block:: none

  noise().text(text: """Hello
  World""").write(o0)

**Arrow Functions:**
Arrow functions currently support only zero-argument expression lambdas: ``() => expr``. Their primary use is deferred evaluation in control structures or future callbacks.

**Comments and separators:**
``//`` starts a line comment. ``/* ... */`` is a block comment, and block comments do not nest. Comments can go before ``search``, between statements, after ``render()``, and before or after the ``.`` in a chain. The parser accepts comments inside argument lists, arrays, and objects. Comments inside an ``if``, ``elif`` or ``else`` block can appear before a statement or before the closing brace. The parser accepts them, and the unparser preserves them. A ``;`` can come before ``search`` and after ``search``, a statement or ``render()``. It is optional.

Language Features
-----------------

Functions & Arguments
^^^^^^^^^^^^^^^^^^^^^

Functions accept arguments positionally, as named keywords, or as a mix of both within a single call.

**Positional arguments:**

.. code-block:: none

  noise(10, 2, 50)

**Keyword arguments:**

.. code-block:: none

  noise(type: 10, octaves: 2, scaleX: 50)

.. _shader-language-mixed-arguments:

**Mixed arguments:**

.. stability:begin lang.mixedArguments

.. note::

   Experimental. Complete and supported in Noisemaker 1.x, outside the 1.x stability guarantee. It seeds the Noisemaker 2.x feature set. See :ref:`shader-experimental`.

.. stability:end lang.mixedArguments

Positional and keyword arguments may be interleaved in any order. This is what
lets :ref:`scene() <shader-scene>` carry renderer settings as keywords alongside
its child nodes as positional arguments.

.. code-block:: none

  search synth

  scene(ambient: 0.15, camera(fov: 60), mesh("sphere"), background: [0, 0, 0]).write(o0)
  render(o0)

The binding rule: keywords claim their own parameter slots by name, wherever
they appear in the call. The positionals are then bound **in source order to the
slots no keyword claimed**, left to right. A positional never occupies a slot a
keyword already holds — where it would have landed on one, it shifts to the next
unfilled slot instead. This is deliberate, and it is what makes the interleaving
above work at all.

Given ``blur(amount, angle, quality)``, all three of these bind ``amount: 0.9``,
``angle: 0.5`` and ``quality: 4``:

.. code-block:: none

  blur(0.9, 0.5, 4)
  blur(0.9, angle: 0.5, 4)
  blur(angle: 0.5, 0.9, 4)

In the second call, ``4`` would have reached ``angle`` by position; because
``angle:`` is already claimed, it shifts to ``quality``. A positional left
over once every slot is filled would bind to nothing, so the validator reports
the error ``S009``: ``Too many positional arguments for blur(): 'blur' takes
3``, and the program does not compile.

The parser accepts line and block comments inside call arguments, arrays, and
objects, but skips them. Re-emitted DSL omits those comments. Comments on their
own lines between statements survive that round trip.

Numeric arguments support inline arithmetic (``+``, ``-``, ``*``, ``/``) and constants like ``Math.PI``. Color arguments accept unquoted ``#RGB``, ``#RRGGBB``, or ``#RRGGBBAA`` hex codes. Color parameters also accept ``vec3(r, g, b)`` and ``vec4(r, g, b, a)`` constructors.

.. _shader-language-vectors:

**Vector parameters:**

Some effects accept multi-component vector parameters. Use the built-in vector constructors:

* ``vec2(x, y)`` — 2-component vector
* ``vec3(x, y, z)`` — 3-component vector
* ``vec4(x, y, z, w)`` — 4-component vector

.. code-block:: none

  effect(param: vec2(0.5, 0.25)).write(o0)

Each component of a ``vec3(x, y, z)`` value is a number or a binding:
``osc()``, ``midi()``, ``audio()``, or a name that ``let`` binds to one of
them. This applies to a ``vec3`` effect parameter, and to a scene node's
``pos``, ``rot`` and ``scale``. A name that ``let`` binds to a ``vec3`` value
is accepted wherever a ``vec3`` is.

.. code-block:: none

  search synth3d, render

  let sweep = osc(type: saw)
  noise3d().renderLandscape3d(lightDirection: vec3(-0.4, sweep, 0.6)).write(o0)

In an effect parameter, a bound component selects within the parameter's
range for that component, as a bound number parameter does: the value is
``min + v * (max - min)`` for that component's ``min`` and ``max``, where
``v`` is the binding's ``0..1`` value. A parameter without a range takes
``v`` as it is. In a scene, a component follows the scene's own binding
rules. The unparser writes each component back in its source form. A
``vec2`` value accepts numbers only.

**Array literals:**

Array literals contain comma-separated numbers in square brackets. They
provide an additional input form for any vector-valued argument. The parser
and validator handle them like ``vec2()``, ``vec3()``, and ``vec4()``.
The unparser preserves the ``[…]`` form through a parse → unparse cycle.
Vector constructor calls remain unchanged. They remain the canonical form
for programs that already use them.

.. code-block:: none

  effect(param: [0.5, 0.25]).write(o0)
  effect(quad: [0.05, 0.05, 0.45, 0.95]).write(o0)

Elements may be any numeric expression (negative numbers, arithmetic,
``Math.PI``). The validator does not enforce array length. It passes every declared
element to the runtime.

For a ``vec4`` parameter whose effect definition sets ``ui.format: 'vector'``,
the unparser writes four finite numeric values as an array literal without
rounding or color clamping. Remap's packed vertex parameters use this format
to preserve exact coordinates when the editor regenerates DSL. Other
``vec4`` parameters retain their existing formatting. See :doc:`effects`
for the definition contract.

Variables & Aliases
^^^^^^^^^^^^^^^^^^^

Programs may declare variables with ``let`` and reuse them. Variables can alias functions or capture partial applications.

.. code-block:: none

  let pattern = noise
  pattern(10).write(o0)

**Semantics:**

Each chain uses the value from the latest ``let`` statement before that
chain. A later ``let`` statement does not change an earlier chain. Inside a
block, a ``let`` statement applies to the rest of that block. It does not
change values outside the block.

* ``let x = noise``: ``x`` becomes an alias for the ``noise`` function.
* ``let y = noise(10)``: ``y`` stores a **partial application** with ``type``
  set to ``10``. It does *not* execute the effect.
* ``y(2)``: Creates a new Effect Instance by appending ``octaves: 2`` to the
  stored positional arguments. The original ``y`` remains unchanged
  (immutable).

Legacy shaders
^^^^^^^^^^^^^^

The ``shaders`` directive, written after ``search`` and before the first
statement, pins a program to the 1.x shader catalog instead of the 2.x catalog.
A program has at most one ``shaders`` directive. The unparser writes it on its
own line after ``search`` and before ``gamut`` and ``seed``. Its value is a 1.x
version without leading zeros, at major, minor, or patch precision:

* ``shaders 1`` resolves to the floating 1.x line (``/1/``).
* ``shaders 1.0`` resolves to the floating 1.0 line (``/1.0/``).
* ``shaders 1.0.353`` resolves to that exact release (``/1.0.353/``).

On the web, the renderer loads the requested line or release from the shader
CDN into an isolated edition store so 2.x registries are not mutated. A host
can also supply the 1.x shader bundles directly through
``legacyShadersProvider``. Forward migration leaves programs with a ``shaders``
directive unchanged. A program may combine ``shaders`` with ``gamut p3`` to run
1.x shaders with wide-gamut presentation.

.. code-block:: none

  search synth, filter
  shaders 1

  noise(scaleX: 4)
    .bloom()
    .write(o0)

  render(o0)

Wide gamut
^^^^^^^^^^

The ``gamut`` directive, written after ``search`` and before the first
statement, declares that a program's colors may leave sRGB. The unparser writes
it on its own line after ``search``. Its
value is ``p3``. On a Display P3 canvas (the renderer's ``colorOutput:
'display-p3'``), the present step then skips its sRGB clamp, so the program's
colors outside sRGB reach the display. When the browser can decode a photo in
Display P3, the program keeps its colors outside sRGB. A frame export with a
``display-p3`` descriptor skips the sRGB clamp too. Other programs decode photos
in sRGB and keep the display clamp. On WebGL2 without ``unpackColorSpace``, the
renderer can use a 2D canvas to decode a photo in either color space. A browser
that cannot decode the photo in Display P3 uses its default upload. A program
has at most one ``gamut`` directive.

.. code-block:: none

  search synth, filter
  gamut p3

  noise(scaleX: 4)
    .bloom()
    .write(o0)

  render(o0)

Seeded randomization
^^^^^^^^^^^^^^^^^^^^

A program can draw random values that stay in its source. The ``seed``
directive, written after ``search``, sets the program seed, a whole number
from 0 to 4294967295. A program without it draws from seed 0. Changing the
seed changes every draw; the source does not change.

.. code-block:: none

  search synth
  seed 7

  let size = randInt(40, 90)
  noise(scaleX: size, scaleY: size, octaves: pick(1, 2, 3)).write(o0)

* ``rand()`` and ``rand(min, max)``: a decimal from ``min`` to ``max``.
* ``randInt(min, max)``: a whole number from ``min`` to ``max``, both included.
* ``pick(a, b, ...)``: one of its arguments. ``pick(choices(effect, parameter))``
  picks one of a parameter's choices.
* ``chance(p)``: ``true`` with probability ``p``, from 0 to 1.
* ``randColor(h:, s:, v:)``: a color. A component left out is drawn.

Each call draws from the seed and from where it is written: its effect, its
parameter and its place in the value. Adding, removing or editing one call
changes no other draw. A ``let`` draws once, and every use of it shares the
value. A call with its own ``seed:`` argument draws the same value whatever
the program seed.

An element draws under its occurrence name: its effect and its place among
that effect's elements in source order, such as ``noise_2``. An effect
written in a ``let``, in its chain or passed as a value inside it, takes its
place where the ``let`` is written, once, however many times the ``let`` is
used. An element of the ``let``'s chain draws under the ``let``'s name with
that occurrence name, or with an ``_id:`` written in the ``let`` or where it
is called. Every use of the ``let`` without an ``_id:`` of its own shares its
draws, and so does every use of an ``_id:`` written in the ``let``.

With a ``seed`` directive, an effect whose ``seed`` parameter is not set
takes a seed drawn from the program seed, different for each effect. The
drawn seed is not written into the source; an explicit ``seed:`` wins. A
program without the directive keeps every effect's own default.

``_seed:`` gives one element or one ``use`` its own seed. Its draws, and its
effects' seeds, then come from that seed alone, so ``use(edgePass, _seed:
12)`` names the same variation of ``edgePass`` in any program.

A ``part`` names a fragment for reuse. ``use`` inserts it as a chain's start,
as a chain element, or as a statement when the part holds whole chains.
Arguments to ``use`` replace the part's top-level ``let`` values.
``maybe(p)`` includes its block with probability ``p``.

.. code-block:: none

  part edgePass {
      .edge(amount: rand(100, 300))
  }
  part cellBase {
      let scale = randInt(40, 90)
      cell(scale: scale)
  }

  use(cellBase, scale: 70)
  maybe(0.5) {
      .posterize(levels: randInt(3, 10))
  }
  .use(edgePass)
  .write(o0)

Each ``use`` draws separately. ``use(pick(cellBase, perlinBase))`` picks a
part. A part is declared before it is used, and parts are local to their
program. The source keeps ``part``, ``use`` and ``maybe`` as written.

Random calls may appear in parameter values, ``let`` values, vectors,
arithmetic, automation arguments and ``if`` conditions. They may not choose a
surface or an effect, appear in a directive, or appear in an arrow function,
which runs on every frame. The names are not keywords: a ``let`` may use them,
and then hides the function where it is visible.

Partials
^^^^^^^^

Invoking variables that store function calls merges stored arguments with call-site arguments.

.. code-block:: none

  let tuned = noise(type: 10, scaleX: 25)
  tuned(scaleX: 50).write(o0)

**Merge Rules:**


* **Positional Arguments:** Appended to the stored arguments.
* **Named Arguments:** Merged with stored arguments. **Call-site arguments override stored arguments** if keys conflict.
* **Duplicate Keys:** If a call provides a named argument multiple times, the last value wins.

Control Flow
^^^^^^^^^^^^

The language supports ``if``, ``elif``, ``else`` for conditionals.

.. note::

  The parser and validator support control flow syntax, but the runtime does not yet execute branches. Programs using these constructs will not execute until the pipeline gains full support.

**Arrow Functions:**
Arrow functions (``() => expr``) are **lazy expressions**. The evaluator passes them unchanged to the effect or control structure without evaluating them immediately. That recipient determines when or whether to evaluate them.

.. _shader-language-element-ids:

Element Ids
^^^^^^^^^^^

A chain element can carry an id with the ``_id:`` keyword. The chain elements
are effect calls, a starter passed as a value included, and the builtins
``read``, ``read3d``, ``write`` and ``write3d``.

.. code-block:: none

  search synth, filter

  noise(_id: "pond", octaves: 4)
    .invert(_id: "flip")
    .write(o0, _id: "out")

  read(_id: "again", surface: o0)
    .write(o1)

The value is a string literal of letters, digits and ``_`` that starts with a
letter. Any other value, a name bound by ``let`` included, is an error, reported
where it is written.

* An id is unique among the element ids of its program. Element ids are a
  namespace of their own: the ``id:`` of scene nodes and of subchains keeps its
  meaning, and ``scene()`` and ``subchain`` take no ``_id:``. Nor does a
  ``read()`` or ``read3d()`` passed as a parameter value, which is a surface,
  not a chain element.
* When two elements have the same id, the first one in compile order keeps it,
  and the later one gets the warning ``S010``. Compile order follows the
  program, except that the values passed to a call's parameters compile before
  the call, in the order the effect declares those parameters, and a ``let``
  value compiles where it is used.
* An ``_id:`` inside a ``let`` value that is used more than once is the error
  ``S011``, because the uses would share one id. Give each use its own id where
  it is called:

.. code-block:: none

  search synth

  let base = noise(octaves: 4)
  base(_id: "left").write(o0)
  base(_id: "right").write(o1)

* Inside a part body, ids are a namespace of their own for each use of the
  part. An ``_id:`` there is an error unless every ``use`` of the part, and of
  every part that uses it, carries its own ``_id:``. Each use then keeps its
  own state for the element (see :ref:`element-state-keys`):

.. code-block:: none

  search synth, filter

  part loop {
      .feedback(_id: "fb")
  }
  noise().use(loop, _id: "left").write(o0)
  noise().use(loop, _id: "right").write(o1)

The unparser writes ``_id:`` back as the first keyword of its element. A program
without ``_id:`` compiles and unparses as it did before.

Subchains
^^^^^^^^^

Subchains group contiguous effects within a chain. Each group forms one unit that you can identify, manipulate, and reason about.

**Syntax:**

.. code-block:: none

   .subchain(name: "group name", id: "unique_id") {
     .effect1()
     .effect2(param: value)
   }

**Arguments:**

* ``name`` (optional): A human-readable label for the subchain.
* ``id`` (optional): A unique identifier for programmatic access.

You can omit both arguments or pass ``name`` as a positional argument. Keyword arguments must be comma-separated. Missing comma separators (``P010``) or unknown/duplicate keys (``P008``, ``P009``) produce parser warnings in standard mode or syntax errors when compiled with ``subchainArguments: 'strict'``.

**Examples:**

.. code-block:: none

   search synth, filter, render

   noise()
     .subchain(name: "feedback loop", id: "fb1") {
       .loopBegin()
       .loopEnd()
     }
     .subchain(name: "color grading") {
       .adjust(mode: hsv)
       .adjust(rotation: 180, saturation: 0.5)
     }
     .write(o0)

   render(o0)

**Rules:**

* Subchains cannot be empty—they must contain at least one effect.
* Subchains cannot be the first element in a chain. They require input from a preceding effect.
* Effects inside subchains cannot be generators (e.g., ``noise()``, ``solid()``).
* Subchains are chainable—the output flows through to subsequent effects after the closing brace.
* Effects inside subchains use the same argument syntax as regular chain effects.

**Use Cases:**

* Grouping related effects for organizational clarity.
* Marking effect groups for UI controls or programmatic manipulation.
* Defining reusable patterns within complex compositions.
* Enabling downstream tools to identify and operate on logical effect groups.

.. _shader-language-camera:

Camera
^^^^^^

.. stability:begin effects.spatialCamera

.. stability:end effects.spatialCamera

Spatial VJ and Tiles effects marked ``effects.spatialCamera`` use the program
camera as an offset from their animated shot. The default view preserves
the original framing. Moving the eye changes parallax, and changing the
field of view scales the lens relative to the authored framing.

A program has one camera. A program with a scene declares it with the scene's
``camera()`` node (see :ref:`shader-scene`). A program with no scene declares
it with a ``camera(…)`` statement in the program body, after the directives.
The statement has no ``write()``: it declares the camera and draws nothing.

.. code-block:: none

  search synth

  let sweep = osc(type: saw)
  camera(pos: vec3(sweep, 0, 5), target: [0, 0, 0], fov: 50)

  noise().write(o0)
  render(o0)

``projection`` is a scene-compiler keyword only. See :ref:`shader-scene-hierarchy`.
Every keyword has a default. A program with no declaration has the default camera.

.. list-table::
   :header-rows: 1
   :widths: 12 18 18 52

   * - Keyword
     - Default
     - Binding range
     - Rule
   * - ``pos``
     - ``[0, 0, 5]``
     - ``-100..100``
     - Eye position. It must not equal ``target``.
   * - ``target``
     - ``[0, 0, 0]``
     - ``-100..100``
     - Look-at point.
   * - ``up``
     - ``[0, 1, 0]``
     - ``-1..1``
     - Up direction. A ``up`` parallel to the view takes the fallback of
       :ref:`shader-scene`.
   * - ``fov``
     - ``60``
     - ``1..179``
     - Vertical field of view of a perspective view, in degrees: greater
       than ``0`` and at most ``179``.
   * - ``height``
     - ``2``
     - ``0.01..100``
     - Vertical extent of an orthographic view: greater than ``0``.
   * - ``near``
     - ``0.1``
     - ``0.0001..10000``
     - Near clip distance: greater than ``0``.
   * - ``far``
     - ``1000``
     - ``0.0001..10000``
     - Far clip distance: greater than ``near``.

``camera()`` takes keyword arguments only. ``pos``, ``target`` and ``up`` take
three numbers, written as an array or ``vec3()``. A value outside its rule is
a compile error with its line and column, and so is a ``pos`` equal to its
``target``, defaults included: ``camera(pos: [0, 0, 0])`` meets the default
``target``.

``fov``, ``height``, ``near`` and ``far`` accept ``osc()``, ``midi()`` and
``audio()``, and ``pos``, ``target`` and ``up`` accept them per component. A
bound field selects within its binding range by the rule of an effect
parameter: ``fov: osc(type: saw)`` sweeps ``1`` to ``179`` degrees
once per loop. The renderer evaluates the bound fields for each frame, and
checks the whole camera before the frame does any work. A frame whose camera
breaks a rule is not drawn: the camera keeps its last valid value and the
renderer reports the error. A ``let`` name may stand for a value or a
component.

A second declaration, in any combination of the statement and the node, is a
compile error at the second one. A ``camera(…)`` statement in a program with a
scene is an error that asks for the camera inside ``scene()``, and one inside a
block is an error too.

The host reads and writes the camera as ``renderer.camera``. A write takes
effect on the next frame. A bound field the host writes holds for that frame,
and the binding resumes after it.

Scenes
^^^^^^

.. stability:begin scene

.. note::

   Experimental. Complete and supported in Noisemaker 1.x, outside the 1.x stability guarantee. It seeds the Noisemaker 2.x feature set. See :ref:`shader-experimental`.

.. stability:end scene

``scene()`` describes a 3D scene — a camera, lights, and a hierarchy of meshes
with PBR materials — which the deferred renderer resolves into a surface. It
behaves like any other generator and must terminate in ``.write(oN)``, so its
output composes with the 2D effect library.

.. code-block:: none

  scene(
    ambient: 0.15,
    camera(fov: 60, pos: [0, 3, 8], target: [0, 0, 0]),
    light(type: "directional", dir: [-1, -1, -1], intensity: 2),
    mesh("sphere", radius: 1.5, pos: [0, 1, 0])
      .material(solid(color: [0.9, 0.9, 0.95]).pbr(metallic: 0.1, roughness: 0.6))
  ).write(o0)

The scene vocabulary is ``scene``, ``camera``, ``light``, ``environment``,
``mesh``, ``volume``, ``group``, ``replicate``, ``iterate``, ``material``, ``solid``, ``surface``, ``pbr``
and ``emit``. ``reflector()`` is a chain link on a node inside the scene, not
a vocabulary word of its own.

Every call is first resolved against the registered effects in the active search
order. ``solid`` is both a scene material source and the ``synth/solid``
generator, and a top-level ``solid()`` under ``search synth`` still compiles to
the 2D effect.

Only ``scene`` falls through to the scene layer when no effect matches, and it
must start its chain — ``noise().scene(...)`` would discard the incoming surface
and instead raises ``scene() is a generator and must start a chain``. The other
names are scene *children*. They live inside a ``scene()`` call and never
reach the chain. Used as a chain element with no effect behind them they raise
``Unknown effect: '<name>'. Scene nodes like <name>() are only valid inside
scene().`` One of them has a second place: a ``camera(…)`` statement on its
own, with no ``write()``, declares the camera of a program with no scene (see
:ref:`shader-language-camera`).

Arguments inside ``scene()`` are preserved as AST and handed to the scene
compiler rather than validated against the effect registry, which is why terms
like ``reflector()`` need no registration and why scene errors surface as
``SyntaxError`` with a line and column rather than as validator diagnostics.

In a bindable scene field, use a :ref:`scalar expression <shader-scene-signals>`
directly. The read-only name ``time`` gives the normalized loop phase.
Multiplication, real division and truncating remainder have equal precedence
and associate to the left. For example, ``1 / 4`` gives ``0.25``, and ``-5 % 3``
gives ``-2``. Use :ref:`shader-scene-colors` for RGB expressions.

Transform components, light intensity and the camera's keywords accept the
same three automation descriptors as effect uniforms in place of numbers:
``osc()``, ``midi()`` and ``audio()``. They are evaluated against the same normalized loop time and the
same live MIDI and audio state, so a scene and the effects around it respond to
one performance.

In ``mesh("grid", segX: 4)``, the quoted name selects a primitive. In
``mesh(mesh0)``, the bare reference selects the slot's loaded geometry at
compile time. See :ref:`shader-scene-geometry` for parameters and loading.

``replicate()`` accepts mesh templates, groups and nested ``replicate()``
calls. All descendants must be of those kinds. The compiler rejects a
``volume()``, camera or light at any depth inside a copy. A scalar
``scale`` expands to a vector in canonical text. See
:ref:`shader-scene-replicate` for the transform order and limits.

``iterate(i: N, ...)`` declares an immutable lexical binder exposing
``i.index``, ``i.pos`` and ``i.count`` across a mesh-only subtree (``mesh()``,
``group()``, ``replicate()`` and nested ``iterate()``). Unknown, escaped,
shadowed and assigned binders are compile diagnostics at their source
positions. See :ref:`shader-scene-iterate` for the binder semantics and limits.

See :ref:`shader-scene` for the full node, material and settings reference,
:ref:`shader-scene-instancing` for the scene instancing substrate registered
under ``scene.instancing``, and :ref:`shader-deferred-rendering` for how the
scene is drawn.

Namespaces
----------

Polymorphic supports a namespace system to organize effects and ensure compatibility.

Built-in I/O
^^^^^^^^^^^^

Pipeline-level I/O operations are globally available. A program still requires
a ``search`` directive, but these operations do not require an ``io`` entry in
its search order:

* ``read(surface)``: Read from a 2D surface (e.g., ``read(o0)``)
* ``write(surface)``: Write to a 2D surface (e.g., ``.write(o0)``)
* ``read3d(vol, geo)``: Read from 3D volume and geometry buffers
* ``write3d(vol, geo)``: Write to 3D volume and geometry buffers
* ``render(surface)``: Set the final render output (program directive)

``render3d()`` is an effect in the ``render`` namespace, not a built-in I/O
operation.

New Namespaces
^^^^^^^^^^^^^^

See :ref:`shader-effects` for the complete namespace list, including Hub collections. Common pipeline namespaces include the following.

* ``synth``: 2D generator effects that create patterns from scratch (noise, shapes, fractals)
* ``filter``: 2D single-input effects that transform images (blur, color adjustment, distortion)
* ``mixer``: Two-input effects that combine images (blend modes, compositing)
* ``render``: Rendering utilities and feedback loops (render3d, pointsEmit, pointsRender, loopBegin/End)
* ``points``: Particle and agent-based simulations (physarum, life, flock, flow)
* ``synth3d``: 3D volumetric generators (noise3d, cell3d, cellularAutomata3d, reactionDiffusion3d)
* ``filter3d``: 3D volumetric processors (flow3d, palette3d)

Classic Namespaces
^^^^^^^^^^^^^^^^^^

The following namespaces contain ports from older versions of our products. They supplement the actively developed and maintained namespaces above. Each namespace offers a different approach to runtime composition.

* ``classicNoisedeck``: These are complex and often slower shaders brought over from the "Classic" Noisedeck.app shader graph.

Custom Namespaces
^^^^^^^^^^^^^^^^^

External integrations can introduce their own top-level namespace at runtime via the ``registerNamespace()`` API, alongside the built-ins listed above. After registration, the ``search`` directive accepts the new id. The namespace behaves like any built-in namespace. The reserved ``user`` namespace is also available without registration for ad-hoc effects.

See :doc:`integration` for the full API: ``registerNamespace(id, descriptor)``, ``unregisterNamespace(id)``, and validation rules.

Search Order
^^^^^^^^^^^^

Every program **must** begin with a ``search`` directive that defines the namespace resolution order. The language requires an explicit search order and has no implicit defaults.

.. code-block:: none

  search synth, filter
  noise().translate().write(o0)

For a call such as ``noise()``, the compiler searches namespaces in order
(``synth``, then ``filter``) until it finds a matching effect.

**Resolution Rules:**

#. **Mandatory Search Directive:** Every program must start with ``search <namespace>, ...`` to specify which namespaces to search and in what order.
#. **Unqualified Identifiers:** Calls like ``noise()`` search namespaces in order until they find a matching effect.
#. **Overrides:** The ``from(ns, fn())`` helper allows sourcing an operation from a specific namespace temporarily (e.g., ``from(synth, noise())``).

**Note:** Inline namespace prefixes (e.g., ``synth.noise()``) are **forbidden** in program chains. Use the ``search`` directive or ``from()`` helper instead.

Enums
-----

Write the member name directly. The parameter selects the enum or the
effect's own choices. Both positional and keyword arguments use this rule,
including calls inside other values.

.. code-block:: none

   search synth, filter
   noise(colorMode: rgb, scaleX: osc(sine), scaleY: audio(band: low))
     .channel(b)
     .palette(index: afterimage)
     .write(o0)

An exact member takes precedence over a same-named variable or state value
in that parameter. For example, with ``let sine = 3``, ``osc(sine)`` uses the
sine wave and ``osc(speed: sine)`` uses a speed of 3. Other identifiers keep
their usual meaning. Older qualified members still parse. Migration and
saving write bare names where the parameter supplies the type. A standalone
variable initializer has no parameter type, so keep its qualifier when
assigning an enum member there.

Palettes
--------

The ``palette`` enum provides named color palettes for effects like ``palette()`` in the ``filter`` namespace. Palettes are cosine gradient functions that map scalar values (typically luminance) to RGB colors.

**Usage:**

.. code-block:: none

   search filter
   read(o0).palette(index: vaporwave).write(o1)

**Available Palettes:**

.. list-table::
   :header-rows: 1

   * - Name
     - Description
   * - ``none``
     - Neutral (grayscale)
   * - ``grayscale``
     - Grayscale gradient
   * - ``afterimage``
     - Warm afterimage effect
   * - ``barstow``
     - Desert sunset tones
   * - ``bloob``
     - Cool cyan and blue
   * - ``blueSkies``
     - Sky blue gradient
   * - ``brushedMetal``
     - Metallic gray tones
   * - ``burningSky``
     - Fiery orange and purple
   * - ``california``
     - Warm sunset colors
   * - ``columbia``
     - Bright magenta and cyan
   * - ``cottonCandy``
     - Soft pink and blue pastels
   * - ``darkSatin``
     - Dark smooth gradient
   * - ``dealerHat``
     - Warm orange and brown
   * - ``dreamy``
     - Soft dream-like tones
   * - ``eventHorizon``
     - Deep space blues
   * - ``fiveG``
     - Vibrant tech colors
   * - ``ghostly``
     - Pale ethereal tones
   * - ``hazySunset``
     - Warm hazy oranges
   * - ``heatmap``
     - Thermal imaging colors
   * - ``hypercolor``
     - Bright neon colors
   * - ``jester``
     - Bold contrasting hues
   * - ``justBlue``
     - Pure blue channel
   * - ``justCyan``
     - Pure cyan (green + blue)
   * - ``justGreen``
     - Pure green channel
   * - ``justPurple``
     - Pure magenta (red + blue)
   * - ``justRed``
     - Pure red channel
   * - ``justYellow``
     - Pure yellow (red + green)
   * - ``mars``
     - Rusty red planet tones
   * - ``modesto``
     - Earthy green and purple
   * - ``moss``
     - Forest green and brown
   * - ``neptune``
     - Deep ocean blues
   * - ``netOfGems``
     - Jewel-toned purples
   * - ``organic``
     - Natural earthy tones
   * - ``papaya``
     - Tropical orange
   * - ``radioactive``
     - Toxic green glow
   * - ``royal``
     - Deep purple royalty
   * - ``santaCruz``
     - Beach sunset colors
   * - ``seventiesShirt``
     - Retro 70s colors
   * - ``sherbet``
     - Citrus orange and pink
   * - ``sherbetDouble``
     - Double-frequency sherbet
   * - ``silvermane``
     - Silver metallic (OkLab)
   * - ``skykissed``
     - Soft pink sky
   * - ``solaris``
     - Solar flare oranges
   * - ``spooky``
     - Halloween orange and black (OkLab)
   * - ``springtime``
     - Fresh spring pastels
   * - ``sproingtime``
     - Bright spring greens
   * - ``sulphur``
     - Yellow sulfur tones
   * - ``summoning``
     - Dark ritual magenta
   * - ``superhero``
     - Bold comic book colors
   * - ``toxic``
     - Poisonous green
   * - ``tropicalia``
     - Tropical paradise (OkLab)
   * - ``tungsten``
     - Cool tungsten lighting
   * - ``vaporwave``
     - 80s synthwave aesthetic
   * - ``vibrant``
     - High saturation colors
   * - ``vintage``
     - Aged photograph tones
   * - ``vintagePhoto``
     - Sepia photo effect

Oscillators
-----------

Oscillators are objects that generate deterministic, time-varying values for
animating effect parameters. When the other fields are literal or
boundary-matched, a whole-number literal ``speed`` produces a seamless repeat
at the animation boundary. Fractional or automated speeds do not guarantee one.

Creating Oscillators
^^^^^^^^^^^^^^^^^^^^

Use the ``osc()`` function to create an oscillator:

.. code-block:: none

   osc(type: sine)

**Parameters:**

.. list-table::
   :header-rows: 1

   * - Parameter
     - Type
     - Default
     - Description
   * - type
     - oscKind
     - ``sine``
     - Oscillator waveform type
   * - min
     - number or automation
     - 0
     - Minimum normalized output (0–1)
   * - max
     - number or automation
     - 1
     - Maximum normalized output (0–1)
   * - speed
     - number or automation
     - 1
     - Loop speed multiplier. Automated values map to -20..20.
   * - offset
     - number or automation
     - 0
     - Phase offset in cycles. Automated values map to -1..1.
   * - seed
     - number or automation
     - 1
     - Random seed (``noise`` and ``noise2d`` types)

**Oscillator Types (oscKind):**

* ``sine`` - Smooth sine wave: 0 → 1 → 0
* ``tri`` - Linear triangle wave: 0 → 1 → 0
* ``saw`` - Sawtooth wave: 0 → 1
* ``sawInv`` - Inverted sawtooth: 1 → 0
* ``square`` - Square wave: 0 or 1
* ``noise`` - Periodic noise (seamlessly looping)
* ``noise2d`` - Two-stage periodic noise: the ``osc2d`` effect's waveform, with both noise stages sampled at a fixed seed-derived position. Stays within 0 → 1 and loops seamlessly at whole-number speeds.

Usage Examples
^^^^^^^^^^^^^^

**Basic oscillating parameter:**

.. code-block:: none

   search synth
   noise(scaleX: osc(type: sine, min: 0.1, max: 0.8)).write(o0)

**Using variables for reusable oscillators:**

.. code-block:: none

   search synth
   let horizontalScale = osc(type: sine, min: 0.1, max: 0.8)
   let verticalScale = osc(type: saw, min: 0.2, max: 1)
   noise(scaleX: horizontalScale, scaleY: verticalScale).write(o0)

**Speed control for synchronized loops:**

.. code-block:: none

   search synth
   // speed: 2 means the oscillator completes 2 cycles per animation loop
   noise(scaleX: osc(type: tri, min: 0.1, max: 1, speed: 2)).write(o0)

**Phase offset for staggered animations:**

.. code-block:: none

   search synth
   let horizontalScale = osc(type: sine, offset: 0)
   let verticalScale = osc(type: sine, offset: 0.25)
   noise(scaleX: horizontalScale, scaleY: verticalScale).write(o0)

**Noise oscillator with seed:**

.. code-block:: none

   search synth
   noise(scaleX: osc(type: noise, min: 0.1, max: 0.8, seed: 42)).write(o0)

Runtime Behavior
^^^^^^^^^^^^^^^^

The pipeline evaluates oscillators each frame from the current animation time. It normalizes time to a 0..1 range over the animation duration (default 10 seconds). It applies the speed multiplier and offset before computing the waveform value.

The waveform yields a value in ``0..1``. ``min`` and ``max`` (each in ``0..1``, default the whole range) narrow it to a sub-range, and the result is then mapped onto the consuming parameter's own declared range — so ``osc(min: 0.2, max: 0.8)`` on ``scale`` sweeps the middle 60% of whatever ``scale`` allows, and no oscillator needs to know a parameter's units. A ``min`` or ``max`` outside ``0..1`` is clamped to it (an effect uniform warns; a :ref:`scene <shader-scene>` rejects it).

Live Input
----------

Use ``midi()`` and ``audio()`` to drive parameters from external signals. Like
``osc()``, both return normalized values that the receiving effect parameter
maps onto its own range. Their numeric fields can also contain other automation
descriptors.

``midi(channel, mode?, min?, max?, sensitivity?, cc: N, nrpn: N, name: "...", id: "...")``

* ``channel``: Fixed MIDI channel 1–16, required unless ``zone`` is supplied.
* ``zone``: Optional keyword-only ``lower`` or ``upper``.
  Selects the newest held note across MPE member channels. Cannot be combined
  with ``channel``. No held note returns ``min``.
* ``members``: Optional keyword-only count 1–15, requiring ``zone``. Omit to
  follow the port's RPN 6 zone configuration, using 15 until configured.
  An explicit count overrides discovery for the binding.
* ``mode``: ``midiMode`` value (default ``velocity``)
* ``min`` / ``max``: Number or automation setting the normalized bounds (default 0..1)
* ``sensitivity``: Number or automation setting trigger falloff (default 1)
* ``cc``: Optional keyword-only controller number (default 1). Use
  ``cc`` for 7-bit CC 0–127, or ``cc14`` for paired 14-bit CC.
  In 14-bit mode, ``cc: N`` selects MSB controller 0–31 and LSB controller
  ``N + 32``. CC values hold independently per device/channel and ignore
  note-off and ``sensitivity``.
* ``nrpn``: Keyword-only parameter address 0–16382, required for
  ``nrpn``. Tracks CC99/98 selection and Data Entry CC6/38 separately
  per device/channel/parameter. Values are normalized from 0–16383.
* ``name`` / ``id``: Optional keyword-only input selector. The ``id`` field requires ``name``.

``pitchBend`` reads the full 14-bit bend position (neutral 8192),
``pressure`` reads channel pressure, and ``polyPressure``
reads key pressure. They work with fixed channels or MPE zones. Zone bindings
read raw member gestures; manager controls remain separately addressable by
fixed channel. Bend is a normalized position, without semitone conversion or
manager/member combination. MIDI 2.0 and general RPN parameter automation are
not exposed. See :doc:`midi-audio` for message handling, held-note selection,
and the distinct byte-update policies for ``cc14`` and NRPN.

``audio(band, min?, max?, channel: N, name: "...", id: "...")``

* ``band`` (required): ``low``, ``mid``, ``high``,
  ``vol``, or ``raw``
* ``min`` / ``max``: Number or automation setting the normalized bounds (default 0..1)
* ``channel``: Optional keyword-only channel 1–32. Alone, it selects a channel
  on the default audio device. Without any selector, the legacy aggregate
  analyser remains in use.
* ``name`` / ``id``: Optional keyword-only device selector. A named audio
  source requires ``channel``; ``id`` requires ``name`` and is authoritative.

Device and channel selection are independent for both functions. A name-only
selector must match exactly one connected device; missing, disconnected,
ambiguous, or unavailable selected sources resolve to ``min``.
``raw`` requires a real host-supplied sample before it becomes ready;
raw silence then maps to the midpoint of the output range.

Audio channel choices must follow the host's actual delivered count. The DSL's
32-channel processing ceiling does not guarantee 32-channel hardware capture:
the Chromium 152 Linux capture path currently requests two channels per device,
and Chromium's Web Audio bridge hands the graph a stereo fold of any track.
See :doc:`midi-audio` for backend limits and capture requirements.

Example:

.. code-block:: none

   search synth
   let floor = audio(band: low)
   let rate = midi(channel: 1, min: floor, max: 1)
   noise(scaleX: osc(type: sine, speed: rate)).write(o0)

These fields support nesting:

- ``osc()``: ``min``, ``max``, ``speed``, ``offset``, and ``seed``
- ``midi()``: ``min``, ``max``, and ``sensitivity``
- ``audio()``: ``min`` and ``max``

Enum values, channel numbers, and MIDI ``cc``, ``nrpn``, and ``members`` must be static literals or
``let`` aliases resolving to valid literals, not live automation. Device
names and IDs must remain quoted string literals.
Bounds are clamped to 0–1 before mapping to the receiving parameter's range.
The language supports up to eight nested levels beneath the outer descriptor.
For selected-device examples, raw audio behavior, and host
integration, see :doc:`midi-audio`.

Pipeline Integration
--------------------

The DSL acts as a high-level builder for the Render Graph defined in :ref:`Pipeline Specification <shader-pipeline>`. For compiler details, see :ref:`Compiler Specification <shader-compiler>`.

Mapping DSL to Effects
^^^^^^^^^^^^^^^^^^^^^^

When the evaluator encounters a function call like ``.bloom(0.5)``:


#. **Lookup:** Retrieves the ``Bloom`` effect definition using the namespace resolution rules.
#. **Instantiation:** Creates a logical instance of the effect.
#. **Parameter Binding:** Binds arguments to the effect's ``globals``.
#. **Chain Connection:** Connects the output of the previous node to the input of the new instance.

Texture I/O
^^^^^^^^^^^

The DSL provides symmetric operations for reading and writing textures:

**2D Textures:**

* **write(surface):** Writes the chain output to a 2D surface.
  
  - Example: ``noise(10).write(o0)``
  - Surfaces: ``o0``-``o7`` (global; references outside this range produce a ``SyntaxError`` at parse time)
  - **Chainable:** ``write()`` can appear mid-chain, passing the texture through to subsequent nodes.
  
    - Example: ``noise().write(o0).blur().write(o1)`` — writes noise to ``o0``, then blurs and writes to ``o1``.
    - Example: ``noise().write(o0).invert().write(o1)`` — ``o0`` has the original noise, ``o1`` has the inverted version.

* **read(surface):** Reads from a 2D surface. Built-in to the pipeline, no namespace required.
  
  - Example: ``read(o0).bloom(0.5).write(o1)``

**3D Textures:**

* **write3d(vol, geo):** Writes to both a 3D volume and its geometry buffer.
  
  - Example: ``noise3d().write3d(vol0, geo0)``

* **read3d(vol, geo):** Reads from both a 3D volume and its geometry buffer (starter form).
  
  - Example: ``read3d(vol0, geo0).render3d().write(o0)``

* **read3d(vol):** Single-arg form for passing volume or geometry references to effect parameters.
  
  - Example: ``cellularAutomata3d(seedVol: read3d(vol0), seedGeo: read3d(geo0))``
  - This mirrors the 2D ``read(o0)`` pattern for surface parameters.

Surfaces and Outputs
^^^^^^^^^^^^^^^^^^^^

The DSL allows writing to named outputs (Surfaces) and reading from them.

**2D Surfaces:**

* **Global Surfaces:** ``o0``-``o7`` are persistent 2D textures.
* **Output:** ``.write(o0)`` marks the chain as writing to ``o0``.
* **Input:** ``read(o0)`` creates a read dependency on ``o0``.
* **None:** ``none`` disables a surface parameter (e.g., ``blendMode(blendTex: none)``).

**3D Volume Surfaces:**

* **Global Volumes:** ``vol0``-``vol7`` are persistent 3D texture volumes (default 64³).
* **Global Geometry Buffers:** ``geo0``-``geo7`` are 2D geometry buffers storing surface normals and depth.
* **Output:** ``.write3d(vol0, geo0)`` writes 3D volume data and geometry to the specified surfaces.
* **Input (starter):** ``read3d(vol0, geo0)`` reads from a volume and its geometry buffer to start a chain.
* **Input (param):** ``read3d(vol0)`` or ``read3d(geo0)`` passes a reference to an effect parameter.
* **None:** ``none`` disables a volume/geometry parameter (e.g., ``cellularAutomata3d(seedVol: none)``).

The geometry buffers store precomputed raymarching results (xyz=surface normal, w=depth), enabling downstream post-processing effects without re-raymarching.

**Agent Particle Surfaces:**

Used by the SMRTicles particle system (see :ref:`SMRTicles <shader-smrticles>`):

* **Position Surfaces:** ``xyz0``-``xyz7`` store agent positions (xyz) and lifecycle state (w).
* **Velocity Surfaces:** ``vel0``-``vel7`` store agent velocities.
* **Color Surfaces:** ``rgba0``-``rgba7`` store agent colors.

The ``pointsEmit`` and ``pointsRender`` wrappers manage these surfaces. Behavior effects read and write these surfaces to update agent state each frame.

**Mesh Surfaces:**

* Each slot from ``mesh0`` through ``mesh7`` stores position, normal and UV textures for a loaded OBJ, glTF or GLB mesh.
* **Loading:** Use ``meshLoader()`` in the pipeline and load mesh files via the API — ``canvas.loadOBJFromURL()`` / ``canvas.loadOBJFromString()`` for OBJ, ``canvas.loadGLTFFromURL()`` / ``canvas.loadGLTFFromString()`` for glTF and GLB. Each takes the target surface as its second argument, defaulting to ``mesh0``.
* **Rendering:** Use ``meshRender()`` to render mesh geometry with lighting and transforms. It takes no surface argument: the effect is bound to ``mesh0``, so load into that surface to render it.

.. _shader-language-gltf:

**glTF and GLB loading:**

.. stability:begin gltf

.. note::

   Experimental. Complete and supported in Noisemaker 1.x, outside the 1.x stability guarantee. It seeds the Noisemaker 2.x feature set. See :ref:`shader-experimental`.

.. stability:end gltf

``canvas.loadGLTFFromURL()`` and ``canvas.loadGLTFFromString()`` load glTF and GLB mesh files. Each takes the target surface as its second argument, defaulting to ``mesh0``.

.. code-block:: javascript

    await canvas.loadEffects(['render/meshLoader', 'render/meshRender'])
    await canvas.compile(`
        search render
        camera(pos: [0, 0, 10], target: [0, 0, 0], up: [0, 1, 0], fov: 60, height: 2)
        meshLoader().meshRender(rotation: vec3(-40, -30, 0)).write(o0)
        render(o0)
    `)
    const loaded = await canvas.loadGLTFFromURL('model.glb', 'mesh0')
    // loaded: { success, vertexCount }, and error when success is false

Feedback Loops
^^^^^^^^^^^^^^

A chain reads texture content from the **previous frame** in either of these cases:

- The current frame has no earlier write to that Surface.
- The chain reads from itself.

This behavior enables feedback effects.

Diagnostics
-----------

.. list-table::
   :header-rows: 1

   * - Code
     - Stage
     - Severity
     - Message
   * - L001
     - Lexer
     - Error
     - Unexpected character
   * - L002
     - Lexer
     - Error
     - Unterminated string literal
   * - L003
     - Lexer
     - Error
     - Unterminated comment
   * - L004
     - Lexer
     - Error
     - Output surface reference out of range
   * - P001
     - Parser
     - Error
     - Unexpected token
   * - P002
     - Parser
     - Error
     - Expected closing parenthesis
   * - P003
     - Parser
     - Error
     - Invalid automation arguments
   * - P004
     - Parser
     - Error
     - Invalid search directive
   * - P005
     - Parser
     - Error
     - Invalid output operation
   * - P006
     - Parser
     - Error
     - Invalid subchain
   * - P007
     - Parser
     - Error
     - Invalid call expression
   * - P008
     - Parser
     - Warning
     - Unknown subchain argument key
   * - P009
     - Parser
     - Warning
     - Duplicate subchain argument key
   * - P010
     - Parser
     - Warning
     - Missing ',' between subchain arguments
   * - P011
     - Parser
     - Error
     - Invalid seed directive
   * - P012
     - Parser
     - Error
     - Invalid gamut directive
   * - P013
     - Parser
     - Error
     - Invalid migration directive
   * - P014
     - Parser
     - Error
     - Invalid shaders directive
   * - S001
     - Semantic
     - Error
     - Semantic validation error, such as an unknown identifier or a chain argument with a non-call expression
   * - S002
     - Semantic
     - Warning
     - Argument out of range
   * - S003
     - Semantic
     - Error
     - Variable used before assignment
   * - S004
     - Semantic
     - Error
     - Cannot assign null or undefined
   * - S005
     - Semantic
     - Error
     - Illegal chain structure
   * - S006
     - Semantic
     - Error
     - Starter chain missing write() call
   * - S007
     - Semantic
     - Warning
     - Deprecated parameter alias
   * - S008
     - Semantic
     - Warning
     - Deprecated effect
   * - S009
     - Semantic
     - Error
     - Too many positional arguments
   * - S010
     - Semantic
     - Warning
     - Duplicate element id
   * - S011
     - Semantic
     - Error
     - Element id in a let value used more than once
   * - S012
     - Semantic
     - Error
     - Invalid random call
   * - S013
     - Semantic
     - Error
     - Random call not allowed here
   * - S014
     - Semantic
     - Warning
     - Key name taken by an _id
   * - S015
     - Semantic
     - Info
     - Scene reads the previous frame of a surface
   * - S016
     - Semantic
     - Error
     - Invalid integer parameter value
   * - S017
     - Semantic
     - Warning
     - More glowing meshes than area lights
   * - S018
     - Semantic
     - Warning
     - Mesh or volume without a part in world light
   * - R001
     - Runtime
     - Error
     - Runtime error. Declared in ``diagnostics.js``. No code emits it.


Common Errors
^^^^^^^^^^^^^


* **S005 (Illegal chain structure):** A non-starter effect cannot begin a chain without an upstream source (use a starter or ``read()`` first), and ``write()``/``write3d()`` require an upstream input. Starters may appear at the start of a chain or inline after another effect, where the received image fills the starter's first unset input of matching kind (or replaces the chain image if none is unset).
* **S006 (Starter chain missing write):** Generator-driven chains must end with ``.write()`` to produce a reusable surface.
* **S007 (Deprecated parameter alias):** The parameter has a new name. The previous name still works. Use the current name.
* **S008 (Deprecated effect):** A newer effect replaces this effect, but the previous effect still works. Use the current name.
* **S010 (Duplicate element id):** Two elements have the same ``_id:``. The first one in compile order keeps it. Give the later one an id of its own.
* **S011 (Element id in a let value used more than once):** A ``let`` value that holds an ``_id:`` is used more than once. Write the ``_id:`` at each use instead.
* **S012 (Invalid random call):** A random call has wrong arguments: an unknown or repeated argument, a missing or non-numeric bound, an empty ``pick()``, a ``choices()`` outside ``pick()``, a call-level ``seed:`` outside 0 to 4294967295, or a random function name that a ``let`` hides.
* **S013 (Random call not allowed here):** A random call stands where its value must be fixed: in ``_seed:``, ``_skip:`` or a call-level ``seed:``, as a surface, in an arrow function evaluated at run time, or in an effect held by a ``let``.
* **S014 (Key name taken by an _id):** An element's occurrence name, such as ``noise_2``, is another element's ``_id:``. The element draws under the name with a ``'`` suffix, such as ``noise_2'``. Give the element an ``_id:`` of its own, or pick a different id, to keep its draws under a name you chose.
* **S015 (Scene reads the previous frame of a surface), info:** A ``scene()`` reads a surface through ``surface()``, ``environment()`` or ``volume()`` that no chain before the scene writes, and the scene's own chain or a later chain does. The scene renders at its chain's place in the program, so it reads that surface's previous frame. Write the surface in a chain before the scene to read this frame's. A part's ``use()`` stands where it is used. A surface that a chain reads before the program writes it is simulation state, which every render steps before the scene, so S015 does not name it.
* **S016** reports an invalid integer parameter value. An integer parameter must be finite. Its magnitude must stay below ``2^24`` both before and after rounding. This check runs before the value is clamped to the parameter's range.
* **S017 (More glowing meshes than area lights):** A scene with ``gi()`` holds more than 64 meshes and copies that can glow. The first 64 in scene order are area lights. The others only add to the bounced light.
* **S018 (Mesh or volume without a part in world light):** A scene with ``gi(mode: "world")`` or ``gi(mode: "full")`` holds a volume or a loaded mesh. They receive world light, but send none and stop none.
