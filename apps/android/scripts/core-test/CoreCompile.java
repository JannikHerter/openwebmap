import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import org.jetbrains.kotlin.buildtools.api.BaseIncrementalCompilationConfiguration;
import org.jetbrains.kotlin.buildtools.api.CompilationResult;
import org.jetbrains.kotlin.buildtools.api.KotlinLogger;
import org.jetbrains.kotlin.buildtools.api.KotlinToolchains;
import org.jetbrains.kotlin.buildtools.api.SourcesChanges;
import org.jetbrains.kotlin.buildtools.api.jvm.JvmPlatformToolchain;
import org.jetbrains.kotlin.buildtools.api.jvm.JvmSnapshotBasedIncrementalCompilationConfiguration;
import org.jetbrains.kotlin.buildtools.api.jvm.operations.JvmCompilationOperation;

/**
 * Kotlin's incremental compiler for core-test.sh, through the Build Tools API (what Gradle's
 * Kotlin plugin uses too). In Java: javac builds it in a second, once per toolchain.
 *
 * <p>CoreCompile {@code <root> <arguments file> <sources file> [<changed file> <removed file>]}:
 * compiles the sources (paths relative to root, one per line) into root/build/classes and keeps
 * what the next compile needs in root/build/ic. With the last two, only what those files affect,
 * on top of the classes that are there. The paths in build/ic are relative to root, so another
 * folder can continue from a copy of build/.
 *
 * <p>Exit status: 0 compiled, 1 errors in the sources, 2 anything else (out of memory, a bug).
 */
public final class CoreCompile {
  public static void main(String[] args) throws Exception {
    Path root = Path.of(args[0]).toRealPath();
    List<String> arguments = Files.readAllLines(Path.of(args[1]));
    List<Path> sources = paths(root, args[2]);
    boolean full = args.length == 3;
    SourcesChanges changes =
        full
            ? SourcesChanges.Unknown.INSTANCE
            : new SourcesChanges.Known(files(root, args[3]), files(root, args[4]));
    Path build = root.resolve("build");
    Path classes = Files.createDirectories(build.resolve("classes"));
    Path ic = Files.createDirectories(build.resolve("ic"));

    KotlinToolchains kotlin =
        KotlinToolchains.loadImplementation(CoreCompile.class.getClassLoader());
    var operation = JvmPlatformToolchain.from(kotlin).jvmCompilationOperationBuilder(sources, classes);
    operation.getCompilerArguments().applyArgumentStrings(arguments);
    // No snapshots of the libraries: core-test.sh never continues from classes that were
    // compiled against others.
    var incremental = operation.snapshotBasedIcConfigurationBuilder(ic, changes, List.of());
    incremental.set(
        JvmSnapshotBasedIncrementalCompilationConfiguration.ASSURED_NO_CLASSPATH_SNAPSHOT_CHANGES,
        !full);
    incremental.set(BaseIncrementalCompilationConfiguration.ROOT_PROJECT_DIR, root);
    incremental.set(BaseIncrementalCompilationConfiguration.MODULE_BUILD_DIR, build);
    incremental.set(BaseIncrementalCompilationConfiguration.FORCE_RECOMPILATION, full);
    // core-test.sh throws the folder away when the compile fails
    incremental.set(BaseIncrementalCompilationConfiguration.BACKUP_CLASSES, false);
    incremental.set(BaseIncrementalCompilationConfiguration.KEEP_IC_CACHES_IN_MEMORY, true);
    operation.set(JvmCompilationOperation.INCREMENTAL_COMPILATION, incremental.build());

    CompilationResult result;
    try (var session = kotlin.createBuildSession()) {
      result =
          session.executeOperation(
              operation.build(), kotlin.createInProcessExecutionPolicy(), new Errors());
    }
    System.exit(
        switch (result) {
          case COMPILATION_SUCCESS -> 0;
          case COMPILATION_ERROR -> 1;
          default -> 2;
        });
  }

  private static List<Path> paths(Path root, String list) throws IOException {
    return Files.readAllLines(Path.of(list)).stream().map(root::resolve).toList();
  }

  private static List<File> files(Path root, String list) throws IOException {
    return paths(root, list).stream().map(Path::toFile).toList();
  }

  /** Prints errors, and with OWM_CORE_TEST_DEBUG=1 why the compiler looks at which file. */
  private static final class Errors implements KotlinLogger {
    private final boolean debug = "1".equals(System.getenv("OWM_CORE_TEST_DEBUG"));

    @Override
    public boolean isDebugEnabled() {
      return debug;
    }

    @Override
    public void error(String message, Throwable cause) {
      System.err.println("error: " + message);
      if (cause != null) cause.printStackTrace();
    }

    @Override
    public void warn(String message, Throwable cause) {
      System.err.println("warning: " + message);
    }

    @Override
    public void lifecycle(String message) {
      System.err.println(message);
    }

    @Override
    public void info(String message) {
      if (debug) System.err.println(message);
    }

    @Override
    public void debug(String message) {
      if (debug) System.err.println(message);
    }
  }

  private CoreCompile() {}
}
