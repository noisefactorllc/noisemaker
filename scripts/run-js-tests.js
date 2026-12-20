#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const repoRoot = path.resolve(__dirname, '..')

/**
 * Ordered list of test modules and helpers.
 * Set `parity` to true when the module depends on the Python implementation.
 */
const testEntries = [
  { file: 'scripts/checkEnums.js', parity: true },
  { file: 'test/rng.test.js', parity: false },
  { file: 'test/constants.test.js', parity: false },
  { file: 'shaders/tests/test_portable_cli_guards.mjs', parity: false },
  { file: 'shaders/tests/test_portable_workspace_manifest_guards.mjs', parity: false },
  { file: 'shaders/tests/test_composition_packages.mjs', parity: false },
  { file: 'shaders/tests/test_w25_noise_range_guards.mjs', parity: false },
  { file: 'shaders/tests/test_loop_seam_guards.mjs', parity: false },
  { file: 'shaders/tests/test_site_serve_guards.mjs', parity: false },
  { file: 'shaders/tests/test_migrate_portable_guards.mjs', parity: false },
  { file: 'shaders/tests/test_w25_p3_guards.mjs', parity: false },
  { file: 'shaders/tests/test_w25_coordinates_guards.mjs', parity: false },
  { file: 'shaders/tests/test_w25_loop_camera_guards.mjs', parity: false },
  { file: 'shaders/tests/test_particle_near_viewer_server_guards.mjs', parity: false },
  { file: 'shaders/tests/test_pin_baselines_stability_guards.mjs', parity: false },
  { file: 'shaders/tests/test_generate_uniform_layouts_guards.mjs', parity: false },
  { file: 'shaders/tests/test_shader_minifier_guards.mjs', parity: false },
  { file: 'shaders/tests/test_bundle_effects_guards.mjs', parity: false },
  { file: 'shaders/tests/test_w25_dropdowns_input_textures_guards.mjs', parity: false },
  { file: 'shaders/tests/test_w25_discrete_starters_guards.mjs', parity: false },
  { file: 'shaders/tests/test_w25_cli_runner_guards.mjs', parity: false },
  { file: 'shaders/tests/test_surface_unused_shaders_guards.mjs', parity: false },
  { file: 'shaders/tests/test_w25_waves_guards.mjs', parity: false },
  { file: 'shaders/tests/test_legacy_statesize_ref_guards.mjs', parity: false },
  { file: 'shaders/tests/test_portable_host_guards.mjs', parity: false },
  { file: 'shaders/tests/test_check_enums_standalone_cli_guards.mjs', parity: false },
  { file: 'shaders/tests/test_w25_waves_tiling_particles_guards.mjs', parity: false },
  { file: 'shaders/tests/test_portable_generators_guards.mjs', parity: false },
  { file: 'shaders/tests/test_manifest_serve_guards.mjs', parity: false },
  { file: 'shaders/tests/test_bundle_shaders_site_guards.mjs', parity: false },
  { file: 'shaders/tests/test_loop_seam_validate_cli_guards.mjs', parity: false },
  { file: 'shaders/tests/test_control_factories_guards.mjs', parity: false },
  { file: 'shaders/tests/test_build_bundle_pin_runner_guards.mjs', parity: false },
  { file: 'shaders/tests/test_web_components_guards.mjs', parity: false },
  { file: 'shaders/tests/test_regress_agreement_attest_guards.mjs', parity: false },
  { file: 'shaders/tests/test_corpus_pin_cli_guards.mjs', parity: false },
  { file: 'shaders/tests/test_realm_pin_near_guards.mjs', parity: false },
  { file: 'shaders/tests/test_audit_viewer_surface_guards.mjs', parity: false },
  { file: 'shaders/tests/test_w25_coords_noise_p3_guards.mjs', parity: false },
  { file: 'shaders/tests/test_package_serve_pin_cli_guards.mjs', parity: false },
  { file: 'shaders/tests/test_w25_input_dropdown_enum_guards.mjs', parity: false },
  { file: 'shaders/tests/test_w25_generators_guards.mjs', parity: false },
  { file: 'shaders/tests/test_w25_loop_camera_agreement_guards.mjs', parity: false },
  { file: 'shaders/tests/test_build_bundle_standalone_guards.mjs', parity: false },
  { file: 'shaders/tests/test_unused_validate_migrate_guards.mjs', parity: false },
  { file: 'shaders/tests/test_loop_seam_manifest_guards.mjs', parity: false },
  { file: 'shaders/tests/test_bundler_site_schema_guards.mjs', parity: false },
  { file: 'shaders/tests/test_bundle_effects_discrete_starters_guards.mjs', parity: false },
  { file: 'shaders/tests/test_w25_particles_tiling_loops_guards.mjs', parity: false },
  { file: 'shaders/tests/test_pin_corpus_guards.mjs', parity: false },
  { file: 'shaders/tests/test_regress_coords_p3_guards.mjs', parity: false },
  { file: 'shaders/tests/test_stability_uniform_intmath_guards.mjs', parity: false },
  { file: 'shaders/tests/test_noise_range_heightmap_guards.mjs', parity: false },
  { file: 'shaders/tests/test_audit_package_surface_guards.mjs', parity: false },
  { file: 'shaders/tests/test_legacy_waves_attest_guards.mjs', parity: false },
  { file: 'shaders/tests/test_migrate_unused_waves_guards.mjs', parity: false },
  { file: 'shaders/tests/test_loop_seam_serve_guards.mjs', parity: false },
  { file: 'shaders/tests/test_parity_framing_validate_guards.mjs', parity: false },
  { file: 'shaders/tests/test_camera_loop_tables_guards.mjs', parity: false },
  { file: 'shaders/tests/test_dropdown_input_enum_strict_guards.mjs', parity: false },
  { file: 'shaders/tests/test_agreement_manifest_pin_strict_guards.mjs', parity: false },
  { file: 'shaders/tests/test_build_scripts_strict_guards.mjs', parity: false },
  { file: 'shaders/tests/test_checkenums_noiserange_build_toggle_guards.mjs', parity: false },
  { file: 'shaders/tests/test_bundle_scripts_strict_guards.mjs', parity: false },
  { file: 'shaders/tests/test_regress_effects_strings_strict_guards.mjs', parity: false },
  { file: 'shaders/tests/test_schema_stability_discrete_strict_guards.mjs', parity: false },
  { file: 'shaders/tests/test_intmath_starters_loops_strict_guards.mjs', parity: false },
  { file: 'shaders/tests/test_noise_particles_tiling_strict_guards.mjs', parity: false },
  { file: 'shaders/tests/test_pin_corpus_layouts_strict_guards.mjs', parity: false },
  { file: 'shaders/tests/test_w25_coords_p3_noise_strict_guards.mjs', parity: false },
  { file: 'test/scripts-w25-checks-guards.test.js', parity: false },
  { file: 'test/scripts-catalog-corpus-guards.test.js', parity: false },
  { file: 'test/portable-harness-artifacts-guards.test.js', parity: false },
  { file: 'test/gaussian-layout-helpers-guards.test.js', parity: false },
  { file: 'test/gaussian-dla-signal-helpers-guards.test.js', parity: false },
  { file: 'test/portable-workspace-gradient-guards.test.js', parity: false },
  { file: 'test/scripts-portable-w25-lib-guards.test.js', parity: false },
  { file: 'test/constants-parity.test.js', parity: true },
  { file: 'test/simplex.test.js', parity: false },
  { file: 'test/simplex-guards.test.js', parity: false },
  { file: 'test/shader-minifier.test.js', parity: false },
  { file: 'test/value.test.js', parity: false },
  { file: 'test/value-parity.test.js', parity: true },
  { file: 'test/value-fixture.test.js', parity: true },
  { file: 'test/points.test.js', parity: false },
  { file: 'test/points-fixture.test.js', parity: true },
  { file: 'test/masks.test.js', parity: false },
  { file: 'test/masks-parity.test.js', parity: true },
  { file: 'test/palettes.test.js', parity: false },
  { file: 'test/palettes-parity.test.js', parity: true },
  { file: 'test/asyncInit.test.js', parity: false },
  { file: 'test/setUniformAliases.test.js', parity: false },
  { file: 'test/backendSourceContract.test.js', parity: false },
  { file: 'test/effectsRegistry.test.js', parity: false },
  { file: 'test/effects-parity.test.js', parity: true },
  { file: 'test/effects.test.js', parity: true }, // Most tests use Python-generated fixtures
  { file: 'test/effects-fixture.test.js', parity: true },
  { file: 'test/composer.test.js', parity: false },
  { file: 'test/composer-tensor-guards.test.js', parity: false },
  { file: 'test/presets-parity.test.js', parity: true },
  { file: 'test/presets-params-parity.test.js', parity: true },
  { file: 'test/presets.test.js', parity: false },
  { file: 'test/presets-guards.test.js', parity: false },
  { file: 'test/mapEffect.test.js', parity: false },
  { file: 'test/presets-render.test.js', parity: false },
  { file: 'test/preset-cycle.test.js', parity: false },
  { file: 'test/colors.test.js', parity: false },
  { file: 'test/canvas.test.js', parity: false },
  { file: 'test/util.test.js', parity: false },
  { file: 'test/cubeCamera.test.js', parity: false },
  { file: 'test/cubeExport.test.js', parity: false },
  { file: 'shaders/tests/test_pipeline.js', parity: false },
  { file: 'shaders/tests/test_audio.js', parity: false },
  { file: 'shaders/tests/test_external_input.js', parity: false },
  { file: 'shaders/tests/test_midi_audio_parser.js', parity: false },
  { file: 'shaders/tests/test_output_surface_range.js', parity: false },
  { file: 'shaders/tests/test_diagnostic_locations.js', parity: false },
  { file: 'shaders/tests/test_subchain_arguments.js', parity: false },
  { file: 'shaders/tests/test_subchain_argument_differential.js', parity: false },
  { file: 'shaders/tests/test_param_aliases.js', parity: false },
  { file: 'shaders/tests/test_transform.js', parity: false },
  { file: 'shaders/tests/test_geometry_gltf_transform_guards.mjs', parity: false },
  { file: 'shaders/tests/test_nested_automation.js', parity: false },
  { file: 'shaders/tests/test_oscillators.js', parity: false },
  { file: 'shaders/tests/test_contract_graph_shape.mjs', parity: false },
  { file: 'shaders/tests/test_contract_parity_session.mjs', parity: false },
  { file: 'shaders/tests/test_contract_delivery_pair.mjs', parity: false },
  { file: 'shaders/tests/test_contract_frame_lifetime.mjs', parity: false },
  { file: 'shaders/tests/test_contract_async_overlay.mjs', parity: false },
  { file: 'shaders/tests/test_demo_mesh_base_path.mjs', parity: false },
  { file: 'shaders/tests/test_compiler_phase2_exit.js', parity: false },
  { file: 'shaders/tests/test-let-roundtrip.mjs', parity: false },
  { file: 'shaders/tests/test_gl_error_gating.js', parity: false },
  { file: 'shaders/tests/test_camera_contract.js', parity: false },
  { file: 'shaders/tests/test_scene_camera_nodes_own_property_guards.mjs', parity: false },
  { file: 'shaders/tests/test_view_context.js', parity: false },
  { file: 'shaders/tests/test_clock_view_context_worm_guards.mjs', parity: false },
  { file: 'shaders/tests/test_framing_corpus_fixture.mjs', parity: false },
  { file: 'shaders/tests/test_cube_driver.js', parity: false },
  { file: 'shaders/tests/test_cube_texture.js', parity: false },
  { file: 'shaders/tests/test_webgpu_binding_parser.js', parity: false },
  { file: 'shaders/tests/test_mrt_cube_target.js', parity: false },
  { file: 'shaders/tests/test_readpixels_single_channel.js', parity: false },
  { file: 'shaders/tests/test_webgl2_depth_buffer.js', parity: false },
  { file: 'shaders/tests/test_webgl2_pass_state.js', parity: false },
  { file: 'shaders/tests/test_webgpu_depth_cache.js', parity: false },
  { file: 'shaders/tests/test_webgpu_mrt_pipeline.js', parity: false },
  { file: 'shaders/tests/test_webgpu_struct_layout.js', parity: false },
  { file: 'shaders/tests/test_remap_contract.js', parity: false },
  { file: 'shaders/tests/test_effect_definition_validation.js', parity: false },
  { file: 'shaders/tests/test_portable_registration.js', parity: false },
  { file: 'shaders/tests/test_portable_display_dimension_array_sparse_guards.mjs', parity: false },
  { file: 'shaders/tests/test_mip_controls.js', parity: false },
  { file: 'shaders/tests/test_pass_fields.js', parity: false },
  { file: 'shaders/tests/test_lifecycle_hooks.js', parity: false },
  { file: 'shaders/tests/test_resource_pooling.js', parity: false },
  { file: 'shaders/tests/test_preflight_resources_bindings_fog_guards.mjs', parity: false },
  { file: 'shaders/tests/test_backend_diagnostics.js', parity: false },
  { file: 'shaders/tests/test_blend_factors.js', parity: false },
  { file: 'shaders/tests/test_frame_metrics.js', parity: false },
  { file: 'shaders/tests/test_definition_schema.js', parity: false },
  { file: 'shaders/tests/test_cross_backend_agreement.mjs', parity: false },
  { file: 'shaders/tests/test_color_output.mjs', parity: false },
  { file: 'shaders/tests/test_webgpu_color_output.mjs', parity: false },
  { file: 'shaders/tests/test_webgl2_color_output.mjs', parity: false },
  { file: 'shaders/tests/test_display_p3_conversion.mjs', parity: false },
  { file: 'shaders/tests/test_present_conversion.mjs', parity: false },
  { file: 'shaders/tests/test_gamut_directive.mjs', parity: false },
  { file: 'shaders/tests/test_shaders_pragma.mjs', parity: false },
  { file: 'shaders/tests/test_shaders_pragma_p3.mjs', parity: false },
  { file: 'shaders/tests/test_pragma_aliases_budget_signals_guards.mjs', parity: false },
  { file: 'shaders/tests/test_wide_gamut_corpus.mjs', parity: false },
  { file: 'test/scene-graph-ci.test.js', parity: false },
  { file: 'test/shader-test-browser.test.js', parity: false },
  { file: 'test/scripts-parity-browser-guards.test.js', parity: false },
  { file: 'test/scripts-catalog-parity-guards.test.js', parity: false },
  { file: 'test/lang-enum-paths-guards.test.js', parity: false },
  { file: 'test/lang-randomize-guards.test.js', parity: false },
  { file: 'test/lang-unparser-guards.test.js', parity: false },
  { file: 'test/lang-seeding-guards.test.js', parity: false },
  { file: 'test/lang-transform-guards.test.js', parity: false },
  { file: 'test/portable-catalog-marcher-guards.test.js', parity: false },
  { file: 'test/scene-bindings-own-guards.test.js', parity: false },
  { file: 'test/emitter.test.js', parity: false },
  { file: 'test/program-state.test.js', parity: false },
  { file: 'test/demo-ui.test.js', parity: false },
  { file: 'test/demo-shaders-lib-guards.test.js', parity: false },
  { file: 'test/generators.test.js', parity: false },
  { file: 'test/parser.test.js', parity: false },
  { file: 'test/evaluator.test.js', parity: false },
  { file: 'test/encoder.test.js', parity: false },
  { file: 'test/cli.test.js', parity: false },
  { file: 'test/portable-definition-descriptor-guards.test.js', parity: false },
  { file: 'test/effect-validator-own-guards.test.js', parity: false },
  // Scene graph engine tests
  { file: 'shaders/tests/test_scene_linalg.js', parity: false },
  { file: 'shaders/tests/test_scene_math.js', parity: false },
  { file: 'shaders/tests/test_scene_math_hierarchy_tiling_guards.mjs', parity: false },
  { file: 'shaders/tests/test_corrective_baselines.js', parity: false },
  { file: 'shaders/tests/test_pin_baselines.js', parity: false },
  { file: 'shaders/tests/test_geometry_primitives.js', parity: false },
  { file: 'shaders/tests/test_mesh_obj_generator.js', parity: false },
  { file: 'shaders/tests/test_generated_marcher_shaders.js', parity: false },
  { file: 'shaders/tests/test_stability_registry.js', parity: false },
  { file: 'shaders/tests/test_edit_point_tiling_includes_guards.mjs', parity: false },
  { file: 'shaders/tests/test_mesh_packing.js', parity: false },
  { file: 'shaders/tests/test_scene_tree.js', parity: false },
  { file: 'shaders/tests/test_gaussian_tree_replicate_own_property_guards.mjs', parity: false },
  { file: 'shaders/tests/test_gltf_loader.js', parity: false },
  { file: 'shaders/tests/test_scene_parser.js', parity: false },
  { file: 'shaders/tests/test_scene_compiler.js', parity: false },
  { file: 'shaders/tests/test_scene_graph_wiring.js', parity: false },
  { file: 'shaders/tests/test_scene_bindings.js', parity: false },
  { file: 'shaders/tests/test_scene_integration.js', parity: false },
  { file: 'shaders/tests/test_scene_split.mjs', parity: false },
  { file: 'shaders/tests/test_scene_composition_signals.js', parity: false },
  { file: 'shaders/tests/test_scene_previous_frame.mjs', parity: false },
  { file: 'shaders/tests/test_gbuffer.js', parity: false },
  { file: 'shaders/tests/test_volume_shaders.js', parity: false },
  { file: 'shaders/tests/test_volume_atlas_size.js', parity: false },
  { file: 'shaders/tests/test_scene_renderer.js', parity: false },
  { file: 'shaders/tests/test_procedural.js', parity: false },
  { file: 'shaders/tests/test_procedural_cube_signal_guards.mjs', parity: false },
  { file: 'shaders/tests/test_clock.js', parity: false },
  { file: 'shaders/tests/test_runtime_options_jsdoc_sparse_guards.mjs', parity: false },
  // DSL language and round-trip
  { file: 'shaders/tests/test_array_literal_additive.mjs', parity: false },
  { file: 'shaders/tests/test_array_literal_roundtrip.mjs', parity: false },
  { file: 'shaders/tests/test_comment_roundtrip.js', parity: false },
  { file: 'shaders/tests/test_scene_roundtrip.js', parity: false },
  { file: 'shaders/tests/test_validator.js', parity: false },
  { file: 'shaders/tests/test_chain_preservation.js', parity: false },
  // Compiler, expander, resource allocation
  { file: 'shaders/tests/test_compiler_phase2.js', parity: false },
  { file: 'shaders/tests/test_expander.js', parity: false },
  { file: 'shaders/tests/test_effect_config_outputs.js', parity: false },
  { file: 'shaders/tests/test_integration.js', parity: false },
  { file: 'shaders/tests/test_resources.js', parity: false },
  { file: 'shaders/tests/test_dimension_percent.mjs', parity: false },
  { file: 'shaders/tests/test_phase2_integration.js', parity: false },
  { file: 'shaders/tests/test_expander_palette.js', parity: false },
  { file: 'shaders/tests/test_palette_expansion.js', parity: false },
  { file: 'shaders/tests/test_outputs.js', parity: false },
  // Effect definition and shader structure
  { file: 'shaders/tests/test_post_shaders.js', parity: false },
  { file: 'shaders/tests/test_webgl_uniforms.js', parity: false },
  { file: 'shaders/tests/test_mode_ui_dependencies.mjs', parity: false },
  { file: 'shaders/tests/test_texture_material_modes.mjs', parity: false },
  { file: 'shaders/tests/test_lighting_height_map.js', parity: false },
  { file: 'shaders/tests/test_edge_renderscale_parity.mjs', parity: false },
  { file: 'shaders/tests/test_lowpoly_modifiers.mjs', parity: false },
  { file: 'shaders/tests/test_strokes_coherence.mjs', parity: false },
  { file: 'shaders/tests/test_wind_halftone_geometry.mjs', parity: false },
  // Renderer and host integration
  { file: 'shaders/tests/test_canvas_apply_step_params.js', parity: false },
  { file: 'shaders/tests/test_canvas_renderer_helpers.mjs', parity: false },
  { file: 'shaders/tests/test_software_rendering.js', parity: false },
  // External input (MIDI / audio)
  { file: 'shaders/tests/test_midi.js', parity: false },
  { file: 'shaders/tests/test_midi_audio_integration.js', parity: false },
  { file: 'test/mcp-config.test.js', parity: false },
  { file: 'test/export-kit-and-demo-html.test.js', parity: false },
  { file: 'test/docs-static-paths.test.js', parity: false, docs: true },
  { file: 'test/docs-static-viewers.test.js', parity: false },
  { file: 'shaders/tests/test_migration_docs.mjs', parity: false, docs: true },
  // Shader parity attestation contracts
  { file: 'shaders/tests/test_shader_parity_attestation.mjs', parity: false },
  { file: 'shaders/tests/test_particle_heightmap_near.mjs', parity: false },
  // W25 scope sets, wave file, ratchet and awaiting-set contracts
  { file: 'shaders/tests/test_w25_ratchet.mjs', parity: false },
  { file: 'shaders/tests/test_w25_dropdowns.mjs', parity: false },
  { file: 'shaders/tests/test_w25_discrete_ints.mjs', parity: false },
  { file: 'shaders/tests/test_lang_arg_enum_diag_discrete_guards.mjs', parity: false },
  { file: 'shaders/tests/test_w25_tiling.mjs', parity: false },
  { file: 'shaders/tests/test_w25_input_textures.mjs', parity: false },
  { file: 'shaders/tests/test_w25_integer_hash.mjs', parity: false },
  { file: 'shaders/tests/test_w25_noise_range.mjs', parity: false },
  { file: 'shaders/tests/test_w25_loop_check.mjs', parity: false },
  { file: 'shaders/tests/test_w25_coordinates.mjs', parity: false },
  { file: 'shaders/tests/test_w25_camera.mjs', parity: false },
  { file: 'shaders/tests/test_w25_starters.mjs', parity: false },
  { file: 'shaders/tests/test_gaussian_ply_guards.mjs', parity: false },
  { file: 'shaders/tests/test_create_noisemaker_pipeline.mjs', parity: false },
  { file: 'shaders/tests/test_shaders_no_js_dependency.mjs', parity: false },
  { file: 'shaders/tests/test_gradient_provider_guards.mjs', parity: false },
  { file: 'shaders/tests/test_heightmap_pin_w25waves_strict_guards.mjs', parity: false },
  { file: 'shaders/tests/test_audit_waves_camera_strict_guards.mjs', parity: false },
  { file: 'shaders/tests/test_portable_package_validate_attest_strict_guards.mjs', parity: false },
  { file: 'shaders/tests/test_point_attribute_layout.mjs', parity: false },
  { file: 'shaders/tests/test_loop_seam_minifier_strict_guards.mjs', parity: false },
  { file: 'shaders/tests/test_dropdowns_inputtex_migrate_strict_guards.mjs', parity: false },
  { file: 'shaders/tests/test_loopseam_agreement_tables_strict_guards.mjs', parity: false },
  { file: 'shaders/tests/test_audit_perf_pin_cli_strict_guards.mjs', parity: false },
  { file: 'shaders/tests/test_agreement_cases_stability_strict_guards.mjs', parity: false },
  { file: 'shaders/tests/test_agreement_serve_framing_strict_guards.mjs', parity: false },
  { file: 'shaders/tests/test_verifier_surface_statesize_strict_guards.mjs', parity: false },
  { file: 'shaders/tests/test_portable_delivery_presented_strict_guards.mjs', parity: false },
  { file: 'shaders/tests/test_scene_finite_lifecycle_strict_guards.mjs', parity: false },
  { file: 'shaders/tests/test_wide_gamut_pin_uniform_strict_guards.mjs', parity: false },
  { file: 'shaders/tests/test_catalog_render_projection_strict_guards.mjs', parity: false },
  { file: 'shaders/tests/test_w25_tiling_discrete_loops_range_strict_guards.mjs', parity: false },
  { file: 'shaders/tests/test_w25_coords_p3_range_strict_guards.mjs', parity: false },
  { file: 'shaders/tests/test_harness_effect_baselines_strict_guards.mjs', parity: false },
  { file: 'shaders/tests/test_bundle_effects_program_guards.mjs', parity: false },
  { file: 'shaders/tests/test_handles_geometry_drawlog_strict_guards.mjs', parity: false },
  { file: 'shaders/tests/test_perf_comparison_viewer_strict_guards.mjs', parity: false },
  { file: 'shaders/tests/test_catalog_oracle_camera_helpers_strict_guards.mjs', parity: false },
  { file: 'shaders/tests/test_gaussian_capacity_intervals_layout_strict_guards.mjs', parity: false },
  { file: 'shaders/tests/test_gaussian_host_render_dla_strict_guards.mjs', parity: false },
  { file: 'shaders/tests/test_gaussian_composition_benchmark_strict_guards.mjs', parity: false },
  { file: 'shaders/tests/test_mesh_generate_benchmark_strict_guards.mjs', parity: false },
  { file: 'shaders/tests/test_scene_playwright_diff_strict_guards.mjs', parity: false },
  { file: 'shaders/tests/test_scene_exports_resources_strict_guards.mjs', parity: false },
  { file: 'shaders/tests/test_scene_comp_runners_own_guards.mjs', parity: false },
  { file: 'shaders/tests/test_gauntlet_repro_strict_guards.mjs', parity: false },
  { file: 'shaders/tests/test_shader_harness_strict_guards.mjs', parity: false },
  { file: 'shaders/tests/test_validate_webgpu_all_strict_guards.mjs', parity: false },
  { file: 'shaders/tests/test_run_js_tests_runner_strict_guards.mjs', parity: false },
  { file: 'shaders/tests/test_image_regression_py_strict_guards.mjs', parity: true },
  { file: 'shaders/tests/test_audit_perf_budget_nan_strict_guards.mjs', parity: false },
  { file: 'shaders/tests/test_fix_wgsl_types_py_strict_guards.mjs', parity: false },
  { file: 'shaders/tests/test_define_runners_strict_guards.mjs', parity: false },
  { file: 'shaders/tests/test_studies_harness_define_own_guards.mjs', parity: false },
  { file: 'shaders/tests/test_delivery_cases_presented_frames_strict_guards.mjs', parity: false },
  { file: 'shaders/tests/test_camera_projection_nan_strict_guards.mjs', parity: false },
  { file: 'shaders/tests/test_agreement_harness_strict_guards.mjs', parity: false },
  { file: 'shaders/tests/test_matched_particle_workload.mjs', parity: false },
  { file: 'shaders/tests/test_record_portable_performance_reference_strict_guards.mjs', parity: false },
  { file: 'shaders/tests/test_mesh_instancing_strict_guards.mjs', parity: false },
  { file: 'shaders/tests/test_scene_replicate_strict_guards.mjs', parity: false },
  { file: 'shaders/tests/test_gaussian_editor_strict_guards.mjs', parity: false },
  { file: 'shaders/tests/test_gaussian_passes_strict_guards.mjs', parity: false },
  { file: 'shaders/tests/test_rendering_mesh_volume_instancing_gaussian_guards.mjs', parity: false },
  { file: 'shaders/tests/test_mesh_renderer_strict_guards.mjs', parity: false },
  { file: 'shaders/tests/test_gaussian_renderer_strict_guards.mjs', parity: false },
  { file: 'shaders/tests/test_primitives_strict_guards.mjs', parity: false },
  { file: 'shaders/tests/test_primitives_instantiate_fog_own_property_guards.mjs', parity: false },
  { file: 'shaders/tests/test_point_view_strict_guards.mjs', parity: false },
  { file: 'shaders/tests/test_view_hierarchy_bindings_guards.mjs', parity: false },
  { file: 'shaders/tests/test_portable_providers_tiling_guards.mjs', parity: false },
  { file: 'shaders/tests/test_portable_worm_descriptor_includes_package_guards.mjs', parity: false },
  { file: 'shaders/tests/test_runtime_renderer_own_property_guards.mjs', parity: false },
  { file: 'shaders/tests/test_edit_history.mjs', parity: false },
  { file: 'shaders/tests/test_ops_proxy.mjs', parity: false },
  { file: 'shaders/tests/test_portable_includes_descriptor_compiler.mjs', parity: false },
  { file: 'shaders/tests/test_scene_composition_language.js', parity: false },
  { file: 'shaders/tests/test_scene_composition_resources.js', parity: false },
  { file: 'shaders/tests/test_harness.js', parity: false },
  { file: 'shaders/tests/test_volume_renderer_strict_guards.mjs', parity: false },
  { file: 'shaders/tests/test_point_resource_strict_guards.mjs', parity: false },
  { file: 'shaders/tests/test_gbuffer_strict_guards.mjs', parity: false },
  { file: 'shaders/tests/test_display_p3_conversion_strict_guards.mjs', parity: false },
  { file: 'shaders/tests/test_runtime_display_validator_tiling_guards.mjs', parity: false },
  { file: 'shaders/tests/test_scene_hierarchy_tree_replicate_strict_guards.mjs', parity: false },
  { file: 'shaders/tests/test_procedural_strict_guards.mjs', parity: false },
  { file: 'shaders/tests/test_scene_binding_specs_channel_strict_guards.mjs', parity: false },
  { file: 'shaders/tests/test_worm_overlay_strict_guards.mjs', parity: false },
  { file: 'shaders/tests/test_scene_renderer_strict_guards.mjs', parity: false },
  { file: 'shaders/tests/test_scene_fog_node_diagnostics_guards.mjs', parity: false },
  { file: 'shaders/tests/test_lang_error_seeding_randomize_draws_tags_guards.mjs', parity: false },
  { file: 'shaders/tests/test_tiling_color_validator_midi_camera_guards.mjs', parity: false },
  { file: 'shaders/tests/test_point_bindings_geometry_tree_signalspecs_guards.mjs', parity: false },
  { file: 'shaders/tests/test_effect_frame_export_backend_guards.mjs', parity: false },
  { file: 'shaders/tests/test_diagnostics_cube_portable_compiler_guards.mjs', parity: false },
  { file: 'shaders/tests/test_coloroutput_extinput_enums_validator_index_guards.mjs', parity: false },
  { file: 'shaders/tests/test_math_mesh_migration_marcher_signals_guards.mjs', parity: false },
  { file: 'shaders/tests/test_tiling_linalg_colors_portable_pkg_guards.mjs', parity: false },
  { file: 'shaders/tests/test_parser_pointview_scenecompiler_expander_viewctx_guards.mjs', parity: false },
  { file: 'shaders/tests/test_capabilities_webgl2_webgpu_canvas_pipeline_guards.mjs', parity: false },
  { file: 'shaders/tests/test_migration_ply_unparser_guards.mjs', parity: false },
  { file: 'shaders/tests/test_tree_validator_transform_guards.mjs', parity: false },
  { file: 'shaders/tests/test_budget_enumpaths_bindingspecs_guards.mjs', parity: false },
  { file: 'shaders/tests/test_gltf_camera_volume_gaussian_pragma_guards.mjs', parity: false },
  { file: 'shaders/tests/test_instancing_post_seeding_aliases_gaussianpasses_guards.mjs', parity: false },
  { file: 'shaders/tests/test_worm_tiling_randomize_replicate_gaussianeditor_guards.mjs', parity: false },
  { file: 'shaders/tests/test_scene_renderer_diagnostics_guards.mjs', parity: false },
  { file: 'shaders/tests/test_demoui_effectselect_programstate_guards.mjs', parity: false },
  { file: 'test/scripts-bundlers-schema-guards.test.js', parity: false },
  { file: 'test/shaders-scripts-guards.test.js', parity: false },
  { file: 'test/shaders-scripts-part2-guards.test.js', parity: false },
  { file: 'shaders/tests/test_intmath_bench_attest_verify_agree_own_guards.mjs', parity: false },
  { file: 'shaders/tests/test_p3_pinpixels_own_guards.mjs', parity: false },
  { file: 'shaders/tests/test_coords_waves_own_guards.mjs', parity: false },
  { file: 'shaders/tests/test_loop_migrate_perf_own_guards.mjs', parity: false },
  { file: 'shaders/tests/test_near_loopcli_own_guards.mjs', parity: false },
  { file: 'shaders/tests/test_agreement_metrics_baselines_delivery_own_guards.mjs', parity: false },
  { file: 'shaders/tests/test_camproj_framing_workload_ref_hooks_own_guards.mjs', parity: false },
  { file: 'shaders/tests/test_harness_catalog_scene_gauntlet_webgpu_own_guards.mjs', parity: false },
  { file: 'test/attest-shader-parity-guards.test.js', parity: false },
  { file: 'test/shader-parity-attestation-guards.test.js', parity: false },
  { file: 'test/portable-package-own-guards.test.js', parity: false },
]

function formatShardValue(value) {
  if (typeof value === 'string') return value
  if (typeof value === 'symbol') return value.toString()
  try {
    return String(value)
  } catch {
    return Object.prototype.toString.call(value)
  }
}

export function parseRunnerFlags(argv = process.argv.slice(2)) {
  if (!Array.isArray(argv)) {
    throw new TypeError('parseRunnerFlags requires an argument array')
  }
  let skipParity = false
  let skipDocs = false
  const forwardedArgs = []
  for (let i = 0; i < argv.length; i++) {
    if (!Object.hasOwn(argv, i) || typeof argv[i] !== 'string') {
      throw new TypeError('CLI arguments must be strings')
    }
    const arg = argv[i]
    if (arg.includes('\0')) {
      throw new TypeError('CLI arguments must not contain NUL bytes')
    }
    if (arg === '--skip-parity') {
      skipParity = true
    } else if (arg === '--skip-docs') {
      skipDocs = true
    } else {
      forwardedArgs.push(arg)
    }
  }
  return { skipParity, skipDocs, forwardedArgs }
}

/**
 * Operator rule: when NM_CHANGED_FILES lists the candidate's changed paths
 * (one per line), run only the test modules that exercise those paths, and
 * keep every such module. A change to this runner itself exercises every
 * module, so a changed path naming this runner selects the whole suite.
 * Unset, the runner executes the whole suite exactly
 * as before. When a selection would still exceed one invocation's time
 * budget, NM_SHARD_COUNT and NM_SHARD_INDEX (from 0) split the selection
 * deterministically by original list position, so the shards together run
 * every selected module. Sharding applies only when NM_CHANGED_FILES is set,
 * so behavior without that variable never changes. A selection that matches
 * no module fails the run instead of passing with zero coverage.
 */
export function parseChangedPaths(value) {
  if (value === undefined) {
    return null
  }
  if (typeof value !== 'string') {
    throw new TypeError('parseChangedPaths requires a string or undefined')
  }
  if (value.includes('\0')) {
    throw new TypeError('parseChangedPaths paths must not contain NUL bytes')
  }

  return value
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
}

export function shardSpec(env = process.env) {
  if (!env || typeof env !== 'object' || Array.isArray(env)) {
    throw new TypeError('shardSpec requires an environment object')
  }
  const rawCount = Object.hasOwn(env, 'NM_SHARD_COUNT') ? env.NM_SHARD_COUNT : undefined
  const rawIndex = Object.hasOwn(env, 'NM_SHARD_INDEX') ? env.NM_SHARD_INDEX : undefined
  const hasCount = rawCount !== undefined && rawCount !== ''
  const hasIndex = rawIndex !== undefined && rawIndex !== ''
  if (!hasCount && !hasIndex) {
    return null
  }
  if (!hasCount || !hasIndex) {
    throw new RangeError('NM_SHARD_COUNT and NM_SHARD_INDEX must both be set when sharding')
  }
  if (
    (typeof rawCount !== 'string' && typeof rawCount !== 'number') ||
    (typeof rawIndex !== 'string' && typeof rawIndex !== 'number')
  ) {
    throw new RangeError(
      `Invalid shard specification: NM_SHARD_COUNT=${formatShardValue(rawCount)}, NM_SHARD_INDEX=${formatShardValue(rawIndex)}`
    )
  }
  const countStr = typeof rawCount === 'string' ? rawCount.trim() : String(rawCount)
  const indexStr = typeof rawIndex === 'string' ? rawIndex.trim() : String(rawIndex)
  if (
    (typeof rawCount === 'string' && rawCount.includes('\0')) ||
    (typeof rawIndex === 'string' && rawIndex.includes('\0')) ||
    !/^\d+$/.test(countStr) ||
    !/^\d+$/.test(indexStr)
  ) {
    throw new RangeError(
      `Invalid shard specification: NM_SHARD_COUNT=${formatShardValue(rawCount)}, NM_SHARD_INDEX=${formatShardValue(rawIndex)}`
    )
  }
  const count = Number(countStr)
  const index = Number(indexStr)
  if (!Number.isSafeInteger(count) || count < 1 || !Number.isSafeInteger(index) || index < 0 || index >= count) {
    throw new RangeError(
      `Out-of-range shard specification: NM_SHARD_COUNT=${formatShardValue(rawCount)}, NM_SHARD_INDEX=${formatShardValue(rawIndex)}`
    )
  }

  return { count, index }
}

export function isDirectEntry(argv1 = process.argv[1]) {
  if (typeof argv1 !== 'string' || !argv1 || argv1.includes('\0')) return false
  try {
    return fs.realpathSync(argv1) === fs.realpathSync(__filename)
  } catch {
    return path.resolve(argv1) === __filename
  }
}

function changedPathKeys(changedPath) {
  const segments = path.relative(repoRoot, path.resolve(repoRoot, changedPath)).split(path.sep)
  const relative = segments.join('/')
  const base = segments[segments.length - 1]

  return [relative, relative.replace(/\.[^.]+$/, ''), base, base.replace(/\.[^.]+$/)]
}

function entryExercises(entry, keys) {
  if (keys.includes(entry.file)) {
    return true
  }

  let content = ''

  try {
    content = fs.readFileSync(path.resolve(repoRoot, entry.file), 'utf8')
  } catch {
    return false
  }

  return keys.some((key) => content.includes(key))
}

function main() {
  const { skipParity, skipDocs, forwardedArgs } = parseRunnerFlags(process.argv.slice(2))
  const changedPaths = parseChangedPaths(process.env.NM_CHANGED_FILES)

  let entries = testEntries

  if (changedPaths !== null) {
    const runnerPath = path.relative(repoRoot, __filename).split(path.sep).join('/')

    if (changedPaths.includes(runnerPath)) {
      entries = testEntries
    } else {
      const keys = changedPaths.flatMap((changedPath) => changedPathKeys(changedPath))

      entries = testEntries.filter((entry) => entryExercises(entry, keys))
    }

    const shard = shardSpec(process.env)

    if (shard) {
      entries = entries.filter((entry) => testEntries.indexOf(entry) % shard.count === shard.index)
    }

    const shardNote = shard ? `, shard ${shard.index}/${shard.count}` : ''
    console.log(`NM_CHANGED_FILES: ${entries.length} of ${testEntries.length} test modules${shardNote}`)

    // Zero selected modules would run nothing and exit 0, so a change could
    // receive no coverage and still pass. Fail instead: the caller then fixes
    // the paths or the module mapping. The operator rule requires every changed
    // path's tests to run; an empty selection cannot honor it.
    if (entries.length === 0) {
      console.error(`NM_CHANGED_FILES: no test module exercises the changed paths; fix the paths or the module list in ${runnerPath}`)
      process.exit(1)
    }
  }

  for (const entry of entries) {
    if ((skipParity && entry.parity) || (skipDocs && entry.docs)) {
      continue
    }

    const resolved = path.resolve(repoRoot, entry.file)
    const runArgs = [resolved, ...forwardedArgs]
    const result = spawnSync('node', runArgs, {
      cwd: repoRoot,
      stdio: 'inherit'
    })

    if (result.status !== 0) {
      process.exit(result.status ?? 1)
    }
  }
}

if (isDirectEntry()) {
  main()
}
