using Nix.Persistence.Migrations;

namespace Nix.Tests.Persistence;

public sealed class LocalResetSecurityTests
{
    private static string Sql()
    {
        var statements = new List<string>();
        LocalResetSecuritySql.Apply(statements.Add);
        return string.Join('\n', statements);
    }

    [Fact]
    public void The_reset_function_is_definer_with_a_safe_search_path_and_only_core_may_call_it()
    {
        var sql = Sql();

        Assert.Contains("SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp", sql, StringComparison.Ordinal);
        Assert.Contains("REVOKE ALL ON FUNCTION nix_local_apply_reset(uuid, text, uuid) FROM PUBLIC", sql, StringComparison.Ordinal);
        Assert.Contains("GRANT EXECUTE ON FUNCTION nix_local_apply_reset(uuid, text, uuid) TO nix_app", sql, StringComparison.Ordinal);
    }

    [Fact]
    public void The_reset_takes_the_person_from_a_just_used_reset_link_and_clears_every_other_way_in()
    {
        var sql = Sql();

        Assert.Contains("l.purpose = 'reset' AND l.used_at > now() - interval '1 minute'", sql, StringComparison.Ordinal);
        foreach (var removed in new[]
                 {
                     "DELETE FROM local_passkey", "DELETE FROM local_totp", "DELETE FROM local_second_step",
                     "DELETE FROM oauth_authorization_code", "DELETE FROM native_login_handoff",
                     "UPDATE personal_access_token t SET revoked_at", "UPDATE browser_session s SET revoked_at",
                     "SET password_hash = p_password_hash",
                 })
        {
            Assert.Contains(removed, sql, StringComparison.Ordinal);
        }
    }
}
