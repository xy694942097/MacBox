import java.io.InputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.Enumeration;
import java.util.jar.JarEntry;
import java.util.jar.JarFile;
import java.util.jar.JarOutputStream;
import org.objectweb.asm.ClassReader;
import org.objectweb.asm.ClassVisitor;
import org.objectweb.asm.ClassWriter;
import org.objectweb.asm.MethodVisitor;
import org.objectweb.asm.Opcodes;

/** Instrument pinned Gson for sandboxed model reflection and host-independent TypeToken defaults. */
public final class PatchGson {
    private static final String FACTORY = "com/google/gson/internal/bind/ReflectiveTypeAdapterFactory";
    private static final String HELPER = "com/google/gson/internal/reflect/ReflectionHelper";
    private static final String CONSTRUCTOR = "com/google/gson/internal/ConstructorConstructor";
    private static int patches;
    private static int propertyReads;

    public static void main(String[] args) throws Exception {
        Path jar = Path.of(args[0]).toAbsolutePath();
        Path temporary = jar.resolveSibling(jar.getFileName() + ".patched");
        patches = 0;
        propertyReads = 0;
        try (JarFile input = new JarFile(jar.toFile()); JarOutputStream output = new JarOutputStream(Files.newOutputStream(temporary))) {
            Enumeration<JarEntry> entries = input.entries();
            while (entries.hasMoreElements()) {
                JarEntry entry = entries.nextElement();
                output.putNextEntry(new JarEntry(entry.getName()));
                try (InputStream bytes = input.getInputStream(entry)) {
                    byte[] content = bytes.readAllBytes();
                    if (entry.getName().equals(FACTORY + ".class")) content = patchFactory(content);
                    if (entry.getName().equals(HELPER + ".class")) content = patchHelper(content);
                    if (entry.getName().equals(CONSTRUCTOR + ".class")) content = patchConstructor(content);
                    if (entry.getName().equals("com/google/gson/reflect/TypeToken.class")) content = patchTypeToken(content);
                    output.write(content);
                }
                output.closeEntry();
            }
        } catch (Throwable error) {
            Files.deleteIfExists(temporary);
            throw error;
        }
        if (patches != 7 || propertyReads != 1) {
            Files.deleteIfExists(temporary);
            throw new IllegalStateException("Unexpected Gson patch counts: hooks=" + patches + ", properties=" + propertyReads);
        }
        Files.move(temporary, jar, StandardCopyOption.REPLACE_EXISTING);
    }

    private static byte[] patchTypeToken(byte[] bytes) {
        ClassReader reader = new ClassReader(bytes);
        ClassWriter writer = new ClassWriter(reader, 0);
        reader.accept(new ClassVisitor(Opcodes.ASM9, writer) {
            @Override public MethodVisitor visitMethod(int access, String name, String descriptor, String signature, String[] exceptions) {
                MethodVisitor method = super.visitMethod(access, name, descriptor, signature, exceptions);
                if (!name.equals("isCapturingTypeVariablesForbidden") || !descriptor.equals("()Z")) return method;
                return new MethodVisitor(Opcodes.ASM9, method) {
                    @Override public void visitMethodInsn(int opcode, String owner, String name, String desc, boolean isInterface) {
                        if (opcode == Opcodes.INVOKESTATIC && owner.equals("java/lang/System")
                                && name.equals("getProperty") && desc.equals("(Ljava/lang/String;)Ljava/lang/String;")) {
                            // As if gson.allowCapturingTypeVariables were unset: keep the strict default.
                            super.visitInsn(Opcodes.POP);
                            super.visitInsn(Opcodes.ACONST_NULL);
                            propertyReads++;
                            return;
                        }
                        super.visitMethodInsn(opcode, owner, name, desc, isInterface);
                    }
                };
            }
        }, 0);
        return writer.toByteArray();
    }

    private static byte[] patchFactory(byte[] bytes) {
        ClassReader reader = new ClassReader(bytes);
        ClassWriter writer = new ClassWriter(reader, ClassWriter.COMPUTE_MAXS);
        reader.accept(new ClassVisitor(Opcodes.ASM9, writer) {
            @Override public MethodVisitor visitMethod(int access, String name, String descriptor, String signature, String[] exceptions) {
                MethodVisitor method = super.visitMethod(access, name, descriptor, signature, exceptions);
                if (!name.equals("getBoundFields") && !name.equals("getFieldNames") && !name.equals("createBoundField")) return method;
                return new MethodVisitor(Opcodes.ASM9, method) {
                    @Override public void visitMethodInsn(int opcode, String owner, String name, String descriptor, boolean isInterface) {
                        if (owner.equals("java/lang/Class") && name.equals("getDeclaredFields")
                                && descriptor.equals("()[Ljava/lang/reflect/Field;")) {
                            super.visitVarInsn(Opcodes.ALOAD, 3);
                            super.visitMethodInsn(Opcodes.INVOKESTATIC, "com/macbox/csp/GsonSecurity", "inspectClass", "(Ljava/lang/Class;)V", false);
                            patches += 1;
                        } else if (owner.equals("java/lang/reflect/Field") && name.equals("getAnnotation")) {
                            // The annotation Class<?> is already on the operand stack.
                            super.visitInsn(Opcodes.DUP);
                            super.visitMethodInsn(Opcodes.INVOKESTATIC, "com/macbox/csp/GsonSecurity", "inspectAnnotation", "(Ljava/lang/Class;)V", false);
                            patches += 1;
                        }
                        super.visitMethodInsn(opcode, owner, name, descriptor, isInterface);
                    }
                };
            }
        }, 0);
        return writer.toByteArray();
    }

    private static byte[] patchHelper(byte[] bytes) {
        ClassReader reader = new ClassReader(bytes);
        ClassWriter writer = new ClassWriter(reader, ClassWriter.COMPUTE_MAXS);
        reader.accept(new ClassVisitor(Opcodes.ASM9, writer) {
            @Override public MethodVisitor visitMethod(int access, String name, String descriptor, String signature, String[] exceptions) {
                MethodVisitor method = super.visitMethod(access, name, descriptor, signature, exceptions);
                if ((!name.equals("makeAccessible") || !descriptor.equals("(Ljava/lang/reflect/AccessibleObject;)V"))
                        && (!name.equals("tryMakeAccessible") || !descriptor.equals("(Ljava/lang/reflect/Constructor;)Ljava/lang/String;"))) return method;
                return new MethodVisitor(Opcodes.ASM9, method) {
                    @Override public void visitMethodInsn(int opcode, String owner, String name, String descriptor, boolean isInterface) {
                        if ((owner.equals("java/lang/reflect/AccessibleObject") || owner.equals("java/lang/reflect/Constructor"))
                                && name.equals("setAccessible")) {
                            super.visitVarInsn(Opcodes.ALOAD, 0);
                            super.visitMethodInsn(Opcodes.INVOKESTATIC, "com/macbox/csp/GsonSecurity", "inspectAccessible", "(Ljava/lang/reflect/AccessibleObject;)V", false);
                            patches += 1;
                        }
                        super.visitMethodInsn(opcode, owner, name, descriptor, isInterface);
                    }
                };
            }
        }, 0);
        return writer.toByteArray();
    }

    private static byte[] patchConstructor(byte[] bytes) {
        ClassReader reader = new ClassReader(bytes);
        ClassWriter writer = new ClassWriter(reader, ClassWriter.COMPUTE_MAXS);
        reader.accept(new ClassVisitor(Opcodes.ASM9, writer) {
            @Override public MethodVisitor visitMethod(int access, String name, String descriptor, String signature, String[] exceptions) {
                MethodVisitor method = super.visitMethod(access, name, descriptor, signature, exceptions);
                if (!name.equals("newDefaultConstructor")) return method;
                return new MethodVisitor(Opcodes.ASM9, method) {
                    @Override public void visitMethodInsn(int opcode, String owner, String name, String descriptor, boolean isInterface) {
                        if (owner.equals("java/lang/Class") && name.equals("getDeclaredConstructor")) {
                            super.visitVarInsn(Opcodes.ALOAD, 0);
                            super.visitMethodInsn(Opcodes.INVOKESTATIC, "com/macbox/csp/GsonSecurity", "inspectClass", "(Ljava/lang/Class;)V", false);
                            patches += 1;
                        }
                        super.visitMethodInsn(opcode, owner, name, descriptor, isInterface);
                    }
                };
            }
        }, 0);
        return writer.toByteArray();
    }
}
