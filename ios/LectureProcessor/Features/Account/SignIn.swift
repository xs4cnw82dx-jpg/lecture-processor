import SwiftUI

struct SignInView: View {
    private enum Mode { case signIn, signUp, reset }
    private enum Field { case email, password, confirm }

    @Environment(AuthStore.self) private var auth
    @State private var mode = Mode.signIn
    @State private var email = ""
    @State private var password = ""
    @State private var confirm = ""
    @State private var showPassword = false
    @State private var busy = false
    @State private var message: String?
    @State private var resetSent = false
    @FocusState private var focus: Field?

    var body: some View {
        ScrollView {
            VStack(spacing: 22) {
                header
                VStack(spacing: 12) {
                    field(icon: "envelope") {
                        TextField("Email address", text: $email)
                            .textContentType(.username).keyboardType(.emailAddress).textInputAutocapitalization(.never).autocorrectionDisabled()
                            .focused($focus, equals: .email)
                            .submitLabel(mode == .reset ? .send : .next)
                            .onSubmit { mode == .reset ? submit() : (focus = .password) }
                    }
                    if mode != .reset {
                        field(icon: "lock") {
                            Group { if showPassword { TextField("Password", text: $password) } else { SecureField("Password", text: $password) } }
                                .textContentType(mode == .signUp ? .newPassword : .password).textInputAutocapitalization(.never).autocorrectionDisabled()
                                .focused($focus, equals: .password)
                                .submitLabel(mode == .signUp ? .next : .go)
                                .onSubmit { mode == .signUp ? (focus = .confirm) : submit() }
                            Button(showPassword ? "Hide password" : "Show password", systemImage: showPassword ? "eye.slash" : "eye") { showPassword.toggle() }
                                .labelStyle(.iconOnly).foregroundStyle(Color.muted).buttonStyle(AreaButtonStyle()).padding(.trailing, -10)
                        }
                    }
                    if mode == .signUp {
                        field(icon: "lock.rotation") {
                            SecureField("Confirm password", text: $confirm).textContentType(.newPassword).focused($focus, equals: .confirm).submitLabel(.go).onSubmit(submit)
                        }
                        Text("Use at least 6 characters.").font(.app(.footnote)).foregroundStyle(Color.muted).frame(maxWidth: .infinity, alignment: .leading)
                    }
                    if mode == .signIn {
                        Button("Forgot password?") { change(.reset) }.font(.app(.subheadline).weight(.medium)).buttonStyle(.roomy).frame(maxWidth: .infinity, alignment: .trailing)
                    }
                }
                if let message { Banner(verbatim: message, tone: .danger, icon: "exclamationmark.triangle.fill") }
                if resetSent { Banner("If an account exists for this address, you will receive a link to choose a new password.", tone: .success, icon: "envelope.badge") }
                Button(action: submit) {
                    if busy { ProgressView().tint(.white) } else { Text(mode == .signIn ? "Sign in" : mode == .signUp ? "Create account" : "Send reset link") }
                }
                .buttonStyle(.primary)
                .disabled(busy || !isComplete)
                if mode != .reset, GoogleSignIn.isAvailable {
                    Button { run { try await auth.signInWithGoogle() } } label: { Label("Continue with Google", systemImage: "g.circle.fill") }.buttonStyle(.secondary).disabled(busy)
                }
                switches
            }
            .padding(24)
            .frame(maxWidth: 460)
            .frame(maxWidth: .infinity)
        }
        .background(Color.canvas)
        .scrollDismissesKeyboard(.interactively)
        .scrollBounceBehavior(.basedOnSize)
    }

    private var header: some View {
        VStack(spacing: 10) {
            Image(systemName: "book.pages.fill").font(.system(size: 34, weight: .semibold)).foregroundStyle(.white)
                .frame(width: 76, height: 76).background(Color.brandFill.gradient, in: .rect(cornerRadius: 20)).accessibilityHidden(true)
            Text(mode == .signIn ? "Welcome back" : mode == .signUp ? "Create your account" : "Reset your password").font(.app(.title).bold()).foregroundStyle(Color.ink)
            Text(mode == .signIn ? "Use the same account as on lectureprocessor.com." : mode == .signUp ? "Use your university email or a major email provider." : "Enter your email address to get a reset link.")
                .font(.app(.subheadline)).foregroundStyle(Color.muted).multilineTextAlignment(.center)
        }
        .padding(.top, 36)
    }

    @ViewBuilder private var switches: some View {
        switch mode {
        case .signIn:
            Button("Create an account") { change(.signUp) }.font(.app(.subheadline).weight(.semibold)).buttonStyle(.roomy)
            if !GoogleSignIn.isAvailable {
                Text("Accounts that sign in with Google on the website cannot sign in here yet.")
                    .font(.app(.footnote)).foregroundStyle(Color.muted).multilineTextAlignment(.center)
            }
        case .signUp, .reset:
            Button("Back to sign in") { change(.signIn) }.font(.app(.subheadline).weight(.semibold)).buttonStyle(.roomy)
        }
    }

    private func field<Content: View>(icon: String, @ViewBuilder content: () -> Content) -> some View {
        HStack(spacing: 12) {
            Image(systemName: icon).foregroundStyle(Color.muted).frame(width: 22).accessibilityHidden(true)
            content()
        }
        .padding(.horizontal, 14)
        .frame(minHeight: 52)
        .background(Color.surface, in: .rect(cornerRadius: 14))
        .overlay(RoundedRectangle(cornerRadius: 14).strokeBorder(Color.line))
    }

    private var isComplete: Bool {
        let hasEmail = email.trimmed.contains("@")
        return switch mode {
        case .signIn: hasEmail && !password.isEmpty
        case .signUp: hasEmail && password.count >= 6 && !confirm.isEmpty
        case .reset: hasEmail
        }
    }

    private func change(_ next: Mode) { withAnimation(.snappy) { mode = next; message = nil; resetSent = false; confirm = "" } }

    private func submit() {
        guard isComplete, !busy else { return }
        if mode == .signUp, password != confirm { message = loc("The passwords do not match."); return }
        focus = nil
        run {
            switch mode {
            case .signIn: try await auth.signIn(email: email.trimmed, password: password)
            case .signUp: try await auth.signUp(email: email.trimmed, password: password)
            case .reset: try await auth.sendPasswordReset(email: email.trimmed); resetSent = true
            }
        }
    }

    private func run(_ action: @escaping () async throws -> Void) {
        busy = true
        message = nil
        Task {
            do { try await action() } catch { if !APIError.isCancellation(error) { message = APIError.from(error).message } }
            busy = false
        }
    }
}

struct VerifyEmailView: View {
    var email: String
    @Environment(AuthStore.self) private var auth
    @Environment(\.scenePhase) private var scenePhase
    @State private var notYet = false

    var body: some View {
        VStack(spacing: 18) {
            Spacer()
            IconTile(icon: "envelope.badge.fill", size: 76)
            Text("Confirm your email address").font(.app(.title2).bold()).foregroundStyle(Color.ink)
            Text("Open the link that was sent to \(email), then come back here.").multilineTextAlignment(.center).foregroundStyle(Color.muted)
            if notYet { Banner("This address is not confirmed yet. Check your spam folder if you cannot find the email.", tone: .warning, icon: "exclamationmark.triangle.fill") }
            Spacer()
            AsyncButton("I have confirmed it") { notYet = try await !auth.checkVerification() }.buttonStyle(.primary)
            AsyncButton("Send the email again") { try await auth.sendVerification(); Toasts.shared.show(loc("Email sent")) }.buttonStyle(.secondary)
            Button("Use another account") { auth.signOut() }.font(.app(.subheadline).weight(.semibold)).buttonStyle(.roomy).padding(.top, 6)
        }
        .padding(24)
        .frame(maxWidth: 460)
        .frame(maxWidth: .infinity)
        .background(Color.canvas)
        .onChange(of: scenePhase) { _, phase in if phase == .active { Task { _ = try? await auth.checkVerification() } } }
    }
}
