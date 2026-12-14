Renderer Output
===============

``CanvasRenderer`` normally presents the selected ``render(oN)`` surface to
its canvas. Output sinks let a host send that same rendered surface to
additional destinations. The bounded frame-export queue provides an
asynchronous GPU-to-CPU path for recording, streaming, or analysis.

A :ref:`scene() <shader-scene>` program presents through the same path: the
scene is drawn into its own texture ahead of the pipeline's frame, blitted
into the surface its ``.write(oN)`` names, and whatever ``render(oN)`` selects
is what sinks and the export queue receive. A single-frame
``renderer.render(t)`` must be awaited before reading back a scene program or a
paced WebGPU simulation (multi-step catch-up, tiled simulation renders, or a
render queued behind in-flight paced work), because those renders complete
asynchronously.

Both APIs require an active compiled pipeline. They belong to that concrete
pipeline. A successful in-place recompile preserves its registered sinks;
switching backends, disposing the renderer, or any fallback that replaces the
pipeline closes the old sinks, and the host must register new ones on the
replacement pipeline.

Output Sinks
------------

A sink must implement ``configure()``, ``submit()``, and ``close()``. It may
also implement ``deferRender()`` and ``onError(error)``.

.. code-block:: javascript

    const sink = {
        configure(descriptor) {},
        submit(textureId, presentationTimestamp) { return true },
        close(options) {},
        deferRender() { return false }, // optional
        onError(error) {} // optional
    }

    const remove = renderer.addSink(sink)

    // Later: unregister and close the sink. Repeated calls are safe.
    remove()

``configure(descriptor)``
    Receives the current output dimensions and format. It runs when the
    pipeline resizes. It also runs immediately when the host adds a sink to an
    already configured pipeline.

``submit(textureId, presentationTimestamp)``
    Receives the selected output texture once per rendered frame. Return
    ``true`` when the sink accepts the frame or ``false`` when it drops the frame.
    Throwing from one sink does not stop the remaining sinks or the renderer.

``close(options)``
    Releases sink resources. During backend loss, ``options.backendLost`` is
    ``true`` so the sink can abandon invalid GPU resources without trying to
    destroy them.

``onError(error)`` (optional)
    Receives errors when a registered sink's ``configure()``, ``submit()``, or
    ``deferRender()`` method throws. The pipeline continues to the other sinks
    and keeps rendering. The pipeline ignores errors that ``onError()`` throws.

``deferRender()`` (optional)
    Requests that the render loop defer drawing this tick while the sink catches
    up (for example, while a video encoder clears a backlog of queued frames).
    While any active sink returns ``true``, the render loop skips that tick's draw
    pass, holding the current canvas contents while animation time continues to
    advance. ``renderer.deferredFrameCount`` tracks the cumulative number of
    deferred frames. Sinks without this method never defer rendering.

The pipeline supplies this descriptor:

.. code-block:: javascript

    {
        width,
        height,
        format: 'rgba8unorm',
        colorSpace: 'srgb',
        alphaMode: 'premultiplied',
        fps: 60
    }

Per-sink counters are available from
``renderer.pipeline.sinkManager.stats.get(sink)`` as ``accepted``, ``dropped``,
and ``failed`` while the sink is registered. Copy them before calling the
removal function if you need them afterward.

Asynchronous Frame Export
-------------------------

``createFrameExportQueue()`` creates a fixed ring of reusable readback slots.
The default is three slots. The ``slots`` value may be any integer from 2 through 8.
When every slot is busy, ``enqueue()`` returns ``false`` immediately instead
of blocking the render loop.

``FrameExportQueue`` is not itself a sink. Adapt it with a small sink.
Poll the queue from the host event loop:

.. code-block:: javascript

    // Compile before creating or registering output resources.
    await renderer.compile(dsl)

    const queue = renderer.createFrameExportQueue({
        slots: 3,
        onError(error) {
            console.error('Frame export failed', error)
        }
    })

    if (!queue) {
        throw new Error('The active backend does not support frame export')
    }

    function consumeFrame(frame, timestamp, context) {
        // frame.data is a top-down Uint8Array of tightly packed RGBA8 rows.
        // Copy it if work will retain the pixels across later callbacks.
        uploadFrame({
            width: frame.width,
            height: frame.height,
            rowStride: frame.rowStride,
            data: frame.data.slice(),
            timestamp,
            context
        })
    }

    const exportSink = {
        configure(descriptor) {
            queue.configure({ ...descriptor, alphaMode: 'straight' })
        },
        submit(textureId, timestamp) {
            return queue.enqueue(textureId, timestamp, consumeFrame, {
                source: 'preview'
            })
        },
        close(options) {
            queue.close(options)
        }
    }

    const removeExportSink = renderer.addSink(exportSink)

    let pollExports = true
    function serviceExports() {
        if (!pollExports) return
        queue.poll()
        requestAnimationFrame(serviceExports)
    }
    serviceExports()

    // Later: stop polling, then unregister and close the queue-backed sink.
    pollExports = false
    removeExportSink()

The host must call ``poll()``. The queue does not create a timer. A completed
callback receives ``(frame, timestamp, context)``. The timestamp and optional
context are the same values passed to ``enqueue()``. ``queue.available`` says
whether a configured, open queue currently has a free slot, and ``queue.stats``
tracks ``accepted``, ``dropped``, ``completed``, and ``failed`` frames.

.. note::

    Reconfiguring or closing a queue releases pending accepted frames without
    invoking their callbacks, incrementing ``dropped`` once for each canceled
    frame before releasing its record. Completed and failed frames are not
    counted again.


Frame Format and Backends
-------------------------

The current WebGL2 and WebGPU backends both support frame export. Both deliver
the same frame contract:

.. code-block:: javascript

    {
        width,
        height,
        rowStride: width * 4,
        data: Uint8Array, // top-down, tightly packed RGBA8
        colorSpace        // the descriptor's: 'srgb' or 'display-p3'
    }

Each slot reuses its frame object and pixel array. Copy ``frame.data`` before a
later delivery on the same slot if the consumer needs to retain it.

The export descriptor accepts ``straight``, ``opaque``, and ``premultiplied``
alpha modes, and its ``colorSpace`` selects the frame's color space:

- ``srgb`` delivers the stored surface values clamped to 0 to 1 without
  color-space conversion, applying the alpha mode directly to the stored
  channels: ``straight`` preserves stored RGBA, ``opaque`` forces alpha to 1,
  and ``premultiplied`` multiplies RGB by alpha.
- ``display-p3`` treats the stored surface values as premultiplied extended
  sRGB, matching canvas presentation. It clamps stored RGB to 0 to 1 (unless
  the program declares ``gamut p3``, read frame by frame) and clamps alpha to
  0 to 1, divides RGB by alpha when alpha is above 0 to recover straight color,
  decodes the sRGB curve, converts the sRGB primaries to Display P3 primaries,
  and encodes the curve again. It then applies the requested alpha mode:

  - ``straight`` clamps the converted straight RGB to 0 to 1 and keeps the
    clamped alpha.
  - ``premultiplied`` multiplies the converted RGB by alpha before clamping to
    0 to 1 and keeps the clamped alpha, matching what the Display P3 canvas
    presents.
  - ``opaque`` preserves the canvas appearance composited over black (the same
    premultiplied RGB clamped to 0 to 1) with alpha forced to 1.

  At alpha 0, stored RGB cannot be unpremultiplied and is converted as written
  and clamped to 0 to 1, with alpha 0 for ``straight`` and ``premultiplied``
  and alpha 1 for ``opaque``.

The pipeline's own sink descriptor is ``srgb``: a sink receives the surface
texture, whose values are extended sRGB. A sink that wants Display P3 frames
configures its frame export queue with a ``display-p3`` descriptor. The
adapters validate ``fps`` as metadata and do not throttle the frame rate.

Frame export does not relax the pipeline rule against synchronous GPU readback
inside an effect pass. It is a bounded asynchronous host-output path, serviced
after rendering through the sink boundary.
